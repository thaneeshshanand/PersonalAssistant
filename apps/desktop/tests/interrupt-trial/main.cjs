// Throwaway measurement for interrupting by voice (D-124, step 0). Not shipped.
//
//   say -o /tmp/reply.wav --data-format=LEI16@24000 "A few sentences of reply."
//   REPLY_WAV=/tmp/reply.wav npx electron apps/desktop/tests/interrupt-trial/main.cjs
//
// The question: while the app speaks through the Mac's speakers, can the
// listening window still find quiet? One window plays speech, as the speaking
// window does (Web Audio, its own process) or as the Mac voices do
// (speechSynthesis). Another, in its own process like the listening window,
// holds the microphone with echo cancelling off and then on, and counts how
// many frames the endpointer would call speech (src/listen/endpoint.ts: 15 dB
// above the room, never below -45 dB). Nothing is said by anyone: every loud
// frame is the app hearing itself.
const { app, BrowserWindow, session } = require('electron');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const WAV = process.env.REPLY_WAV;
const TEXT =
  'You have three things today. The dentist is at half past nine. Lunch with Priya is at one. ' +
  'And the report for Thursday is still open. Tomorrow is free until four in the afternoon.';
const ROOM_MS = 4500;
const SETTLE_MS = 2000;
const FRAME_MS = 32;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const LISTEN = (echo) => `(async () => {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: ${echo}, noiseSuppression: false, autoGainControl: false },
    video: false,
  });
  const context = new AudioContext({ sampleRate: 16000 });
  const node = context.createScriptProcessor(512, 1, 1);
  window.frames = [];
  node.onaudioprocess = (event) => {
    const samples = event.inputBuffer.getChannelData(0);
    let sum = 0;
    for (const value of samples) sum += value * value;
    window.frames.push(10 * Math.log10(sum / samples.length + 1e-12));
  };
  context.createMediaStreamSource(stream).connect(node);
  node.connect(context.destination);
  await context.resume();
  window.hangUp = async () => { for (const track of stream.getTracks()) track.stop(); await context.close(); };
  return stream.getAudioTracks()[0].getSettings().echoCancellation;
})()`;

const PLAY_WAV = (base64) => `(async () => {
  const bytes = Uint8Array.from(atob(${JSON.stringify(base64)}), (c) => c.charCodeAt(0));
  const context = new AudioContext();
  const buffer = await context.decodeAudioData(bytes.buffer);
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  await context.resume();
  source.start();
  return new Promise((resolve) => { source.onended = () => context.close().then(() => resolve(buffer.duration)); });
})()`;

const PLAY_MAC = `new Promise((resolve) => {
  const started = performance.now();
  const utterance = new SpeechSynthesisUtterance(${JSON.stringify(TEXT)});
  utterance.onend = utterance.onerror = () => resolve((performance.now() - started) / 1000);
  speechSynthesis.speak(utterance);
})`;

const at = (values, part) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * part)];
const median = (values) => at(values, 0.5);

function report(label, frames, roomFrames) {
  // The first second and a half is the microphone starting, not the room.
  const room = median(frames.slice(Math.round(1500 / FRAME_MS), roomFrames));
  const limit = Math.max(room + 15, -45);
  const during = frames.slice(roomFrames + Math.round(SETTLE_MS / FRAME_MS));
  const loud = during.filter((db) => db > limit).length;
  let run = 0;
  let longest = 0;
  for (const db of during) {
    run = db > limit ? 0 : run + 1;
    longest = Math.max(longest, run);
  }
  console.log(
    `${label}: room ${room.toFixed(0)} dB, while speaking ${median(during).toFixed(0)} dB (loudest tenth above ${at(during, 0.9).toFixed(0)}), ` +
      `heard as speech ${Math.round((100 * loud) / during.length)}% of the time, ` +
      `longest quiet ${((longest * FRAME_MS) / 1000).toFixed(1)} s of ${((during.length * FRAME_MS) / 1000).toFixed(1)} s`,
  );
}

async function open(partition) {
  const ses = session.fromPartition(partition);
  ses.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === 'media'));
  ses.setPermissionCheckHandler((_contents, permission) => permission === 'media');
  const window = new BrowserWindow({
    show: false,
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' },
  });
  // A file, not a data address: only a page with an origin is offered the microphone.
  await window.loadFile(join(__dirname, 'page.html'));
  return window;
}

// Windows come and go between runs; the trial ends itself.
app.on('window-all-closed', () => undefined);

app.whenReady().then(async () => {
  const sounds = [];
  if (WAV) sounds.push(['Web Audio, another process', PLAY_WAV(readFileSync(WAV).toString('base64'))]);
  sounds.push(['Mac voice', PLAY_MAC]);
  for (const [name, play] of sounds) {
    for (const echo of [false, true]) {
      // Fresh windows each time, so one run's canceller knows nothing of the last.
      const listener = await open(`trial-listen-${name}-${echo}`);
      const player = await open(`trial-speak-${name}-${echo}`);
      try {
        const on = await listener.webContents.executeJavaScript(LISTEN(echo));
        await wait(ROOM_MS);
        const roomFrames = await listener.webContents.executeJavaScript('window.frames.length');
        await player.webContents.executeJavaScript(play);
        const frames = await listener.webContents.executeJavaScript('window.frames');
        await listener.webContents.executeJavaScript('window.hangUp()');
        report(`${name}, echo cancelling ${on ? 'on' : 'off'}`, frames, roomFrames);
      } catch (error) {
        console.log(`${name}, echo cancelling ${echo ? 'on' : 'off'}: failed, ${error.message}`);
      }
      listener.destroy();
      player.destroy();
      await wait(500);
    }
  }
  app.quit();
});
