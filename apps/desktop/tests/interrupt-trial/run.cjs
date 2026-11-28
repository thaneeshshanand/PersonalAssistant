// Throwaway trial for interrupting by voice (D-124): what does stop-word
// listening really hear while a reply plays?
//
//   npx vite build -c tests/interrupt-trial/listen.vite.config.mts
//   say -v Daniel -o /tmp/reply.wav --data-format=LEI16@24000 "A minute of reply."
//   REPLY_WAV=/tmp/reply.wav npx electron tests/interrupt-trial/run.cjs
//
// One window plays the reply as the speaking window does. Another listens as
// the listening page does in interrupt mode, and says what each stretch was
// read as. With TRIAL_SAY set, the Mac's own voice says a stop word every few
// seconds from outside Chromium, which the echo canceller cannot know about,
// so it stands in for a person. Without it, say the words yourself.
//
//   TRIAL_SCAN=heard.wav reads a saved recording again instead; TRIAL_MODEL and TRIAL_WORDS (a hint) change the reading.
//   TRIAL_SECONDS=60  TRIAL_ECHO=0  TRIAL_CUT='{"quietMs":400}'  TRIAL_OUT=heard.wav  TRIAL_PHRASE="Hey Assistant"
const { app, BrowserWindow, net, protocol, session } = require('electron');
const { execFile } = require('node:child_process');
const { readFileSync, writeFileSync } = require('node:fs');
const { join, normalize, sep } = require('node:path');
const { pathToFileURL } = require('node:url');

const desktop = join(__dirname, '..', '..');
const page = join(desktop, 'out', 'interrupt-trial');
const SCAN = process.env.TRIAL_SCAN;
const roots = {
  '/wake-model/': join(desktop, 'resources', 'wake-model'),
  '/speech-model/': join(desktop, 'resources', 'speech-model'),
  '/audio/': SCAN ? require('node:path').dirname(SCAN) : null,
};
const MODEL = process.env.TRIAL_MODEL || 'wake-model';
const WORDS = (process.env.TRIAL_WORDS || '').split(',').map((word) => word.trim()).filter(Boolean);
const SECONDS = Number(process.env.TRIAL_SECONDS || '60');
const ECHO = process.env.TRIAL_ECHO !== '0';
const CUT = JSON.parse(process.env.TRIAL_CUT || '{"quietMs":400,"minSpeechMs":150,"maxStretchMs":3000}');
const PHRASE = process.env.TRIAL_PHRASE || 'Hey Assistant';
const SAY = (process.env.TRIAL_SAY || '').split(',').map((word) => word.trim()).filter(Boolean);
const VOICES = (process.env.TRIAL_VOICE || 'Samantha').split(',');
const EVERY_MS = Number(process.env.TRIAL_EVERY_MS || '6000');

const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; object-src 'none'; base-uri 'none'";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const inside = (root, path) => {
  const file = normalize(join(root, path));
  return file.startsWith(root + sep) ? file : null;
};

app.enableSandbox();
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
app.on('window-all-closed', () => undefined);

const PLAY = (base64) => `(async () => {
  const bytes = Uint8Array.from(atob(${JSON.stringify(base64)}), (c) => c.charCodeAt(0));
  const context = new AudioContext();
  const buffer = await context.decodeAudioData(bytes.buffer);
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  source.connect(context.destination);
  await context.resume();
  source.start();
  window.hush = () => context.close();
  return Date.now();
})()`;

function wav(base64) {
  const data = Buffer.from(base64, 'base64');
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(16000, 24);
  head.writeUInt32LE(32000, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

app.whenReady().then(async () => {
  const ses = session.fromPartition('interrupt-trial');
  ses.protocol.handle('app', async (request) => {
    const path = decodeURIComponent(new URL(request.url).pathname.replace(/^\/$/, '/index.html'));
    const prefix = Object.keys(roots).find((p) => path.startsWith(p));
    const file = prefix ? inside(roots[prefix], path.slice(prefix.length)) : inside(page, path);
    if (!file) return new Response('Not found', { status: 404 });
    const response = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(response.headers);
    if (file.endsWith('.mjs') || file.endsWith('.js')) headers.set('Content-Type', 'text/javascript');
    if (file.endsWith('.wasm')) headers.set('Content-Type', 'application/wasm');
    headers.set('Content-Security-Policy', CSP);
    return new Response(response.body, { status: response.status, headers });
  });
  ses.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === 'media'));
  ses.setPermissionCheckHandler((_contents, permission) => permission === 'media');
  const listener = new BrowserWindow({
    show: false,
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  await listener.loadURL('app://trial/index.html');
  const player = new BrowserWindow({
    show: false,
    webPreferences: { partition: 'interrupt-trial-speak', sandbox: true, contextIsolation: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' },
  });
  await player.loadFile(join(__dirname, 'page.html'));
  try {
    await listener.webContents.executeJavaScript(`trial.load(${JSON.stringify(MODEL)}, ${JSON.stringify(WORDS)})`);
    const listening = SCAN
      ? listener.webContents.executeJavaScript(`trial.scan(${JSON.stringify('/audio/' + require('node:path').basename(SCAN))}, ${JSON.stringify(CUT)}, ${JSON.stringify(PHRASE)})`)
      : listener.webContents.executeJavaScript(`trial.listen(${JSON.stringify({ seconds: SECONDS, echo: ECHO, cut: CUT, phrase: PHRASE })})`);
    if (!SCAN) await wait(1500);
    let said = [];
    let replyAt = null;
    if (SCAN) said = JSON.parse(readFileSync(SCAN + '.json', 'utf8'));
    else if (process.env.REPLY_WAV) {
      replyAt = await player.webContents.executeJavaScript(PLAY(readFileSync(process.env.REPLY_WAV).toString('base64')));
    }
    if (!SCAN && SAY.length > 0) {
      let next = 0;
      const until = Date.now() + SECONDS * 1000 - 5000;
      await wait(3000);
      while (Date.now() < until) {
        const word = SAY[next % SAY.length];
        next += 1;
        const at = Date.now();
        await new Promise((resolve) => execFile('say', ['-v', VOICES[Math.floor((next - 1) / SAY.length) % VOICES.length], word], () => resolve()));
        said.push({ at, until: Date.now(), word });
        await wait(EVERY_MS);
      }
    }
    const { began, heard, loud } = await listening;
    if (replyAt !== null) await player.webContents.executeJavaScript('window.hush()');
    const t = (ms) => ((ms - began) / 1000).toFixed(1).padStart(5);
    console.log(`echo cancelling ${ECHO ? 'on' : 'off'}, cut ${JSON.stringify(CUT)}, reply ${replyAt === null ? 'none' : 'from ' + t(replyAt).trim() + ' s'}`);
    const lines = [
      ...said.map((s) => ({ at: s.at, line: `${t(s.at)}-${t(s.until)}  SAID   ${s.word}` })),
      ...heard.map((h) => ({ at: h.from, line: `${t(h.from)}-${t(h.to)}  heard  ${h.stop ? 'STOP ' : '     '} "${h.text}"  (text ready at ${t(h.ready).trim()})` })),
    ].sort((a, b) => a.at - b.at);
    for (const { line } of lines) console.log(line);
    const hits = said.filter((s) => heard.some((h) => h.stop && h.from > s.at - 300 && h.from < s.until + 300));
    if (said.length > 0) {
      const delays = hits.map((s) => heard.find((h) => h.stop && h.from > s.at - 300 && h.from < s.until + 300).ready - s.until);
      console.log(`stopped on ${hits.length} of ${said.length}; from the end of the word to the stop, ms: ${delays.join(' ')}`);
      const stray = heard.filter((h) => h.stop && !said.some((s) => h.from > s.at - 300 && h.from < s.until + 300));
      console.log(`stops nobody asked for: ${stray.length}`);
    }
    const sorted = [...loud].sort((a, b) => a - b);
    if (loud.length > 0) console.log(`loudness dB: median ${sorted[Math.floor(sorted.length / 2)]}, loudest tenth above ${sorted[Math.floor(sorted.length * 0.9)]}`);
    if (process.env.TRIAL_OUT && !SCAN) {
      writeFileSync(process.env.TRIAL_OUT, wav(await listener.webContents.executeJavaScript('trial.takeAudio()')));
      // The times are kept beside the sound, counted from its start, so it can be read again (TRIAL_SCAN).
      writeFileSync(process.env.TRIAL_OUT + '.json', JSON.stringify(said.map((s) => ({ at: s.at - began, until: s.until - began, word: s.word }))));
    }
  } catch (error) {
    console.log(`failed: ${error.message}`);
  }
  app.quit();
});
