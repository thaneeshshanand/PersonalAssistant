// Checks the real speech and voice models in the built app:  npm run speech:check
//
// Local only, not on GitHub: it needs both models (npm run speech:model), the
// Mac's own voices and its graphics chip. First it makes a recording with a
// Mac voice, plays it to the app through Chromium's stand-in microphone,
// switches on Listen in the app, presses the microphone and compares what
// lands in the message box with what was said. Then the natural voice (D-107)
// reads a reply aloud; the sound it plays is copied out of the speaking
// window, and the listening model must hear the same words in it. Last, with
// always listening on (D-111), the real wake model must pass on only what
// follows the wake phrase. Throwaway data; nothing real is touched. You will
// hear the reply once.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron } from 'playwright-core';

const appDir = join(import.meta.dirname, '..');
const SENTENCES = [
  'Remind me to call Priya on Thursday at half past three.',
  'Add a todo to buy a gift card before Saturday at noon.',
];

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

const launchEnv = (scratch: string, run: string): Record<string, string> => {
  const home = join(scratch, `home-${run}`);
  execFileSync('mkdir', ['-p', home]);
  return {
    ...(process.env as Record<string, string>),
    ASSISTANT_USER_DATA: join(scratch, `data-${run}`),
    ASSISTANT_ENGINE: 'fake',
    ASSISTANT_E2E_HOME: home,
  };
};

/** Mono samples at `rate`, as a 16-bit WAV file. */
function writeWav(file: string, samples: Float32Array, rate: number): void {
  const bytes = Buffer.alloc(44 + samples.length * 2);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(36 + samples.length * 2, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((sample, at) => bytes.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32767), 44 + at * 2));
  writeFileSync(file, bytes);
}

/**
 * The natural voice reads one reply aloud. Returns the sound it played, the
 * reply's words, and how long it took from sending to the first sound.
 */
async function speakNaturally(scratch: string): Promise<{ wav: string; said: string; firstSoundMs: number }> {
  const app = await electron.launch({ args: [appDir, '--use-mock-keychain'], cwd: appDir, env: launchEnv(scratch, 'speak') });
  try {
    const page = await app.firstWindow();
    await page.locator('[data-testid="core-status"][data-phase="running"]').waitFor({ timeout: 30_000 });
    await page.getByRole('navigation').locator('[data-section="settings"]').click();
    const settings = page.getByTestId('voice-settings');
    await settings.getByRole('checkbox', { name: 'Speak replies' }).check();
    await settings.getByRole('radio', { name: 'Natural voice' }).click();
    await settings.getByRole('radio', { name: 'Natural voice', checked: true }).waitFor();
    // Try it opens the speaking window and loads the model.
    const opened = Date.now();
    await settings.getByRole('button', { name: 'Try it' }).click();
    let speak = app.windows().find((window) => window.url().startsWith('app://speak'));
    while (!speak && Date.now() - opened < 20_000) {
      await page.waitForTimeout(100);
      speak = app.windows().find((window) => window.url().startsWith('app://speak'));
    }
    if (!speak) throw new Error('The speaking window did not open.');
    await page.waitForTimeout(6_000);
    // From here every sound the page plays is also kept, for the check to read.
    await speak.evaluate(`(() => {
      globalThis.__played = [];
      globalThis.__firstAt = 0;
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        if (this.buffer) {
          globalThis.__played.push(Array.from(this.buffer.getChannelData(0)));
          globalThis.__firstAt ||= Date.now();
        }
        return start.apply(this, args);
      };
    })()`);
    await page.getByRole('navigation').locator('[data-section="chat"]').click();
    const sent = Date.now();
    await page.getByLabel('Message').fill('add todo call Priya on Thursday afternoon');
    await page.getByRole('button', { name: 'Send' }).click();
    const reply = page.locator('[data-testid="message"][data-role="assistant"]').last();
    await reply.waitFor({ timeout: 15_000 });
    // Speaking ends when the Stop speaking button goes.
    await page.getByRole('button', { name: 'Stop speaking' }).waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Stop speaking' }).waitFor({ state: 'detached', timeout: 60_000 });
    const played = (await speak.evaluate(`({ played: __played, firstAt: __firstAt })`)) as { played: number[][]; firstAt: number };
    const all = played.played.flat();
    // Silence is a failure too: a model can run and make nothing but zeros.
    const level = Math.sqrt(all.reduce((sum, sample) => sum + sample * sample, 0) / Math.max(all.length, 1));
    if (!(level > 0.01)) throw new Error(`The natural voice played ${all.length === 0 ? 'nothing' : 'only silence'}.`);
    // A second of quiet either side, at the model's rate.
    const quiet = new Array<number>(24_000).fill(0);
    const samples = Float32Array.from([...quiet, ...played.played.flat(), ...quiet, ...quiet, ...quiet, ...quiet]);
    const raw = join(scratch, 'natural-24k.wav');
    const wav = join(scratch, 'natural.wav');
    writeWav(raw, samples, 24_000);
    execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', raw, wav]);
    if (process.env['SPEECH_CHECK_KEEP']) execFileSync('cp', [wav, raw, process.env['SPEECH_CHECK_KEEP']]);
    return { wav, said: 'Added "call Priya on Thursday afternoon" to your list.', firstSoundMs: played.firstAt - sent };
  } finally {
    await app.close();
  }
}

/** Plays a recording to the app's stand-in microphone; true when enough of the words were heard. */
async function hear(scratch: string, run: string, wav: string, sentences: string[]): Promise<boolean> {
  const app = await electron.launch({
    args: [
      appDir,
      '--use-mock-keychain',
      '--use-fake-device-for-media-stream',
      // The app lets Chromium's audio service read this file (main/index.ts).
      `--use-file-for-fake-audio-capture=${wav}`,
    ],
    cwd: appDir,
    env: launchEnv(scratch, run),
  });
  let failed = true;
  try {
    const page = await app.firstWindow();
    await page.locator('[data-testid="core-status"][data-phase="running"]').waitFor({ timeout: 30_000 });
    await page.getByRole('navigation').locator('[data-section="settings"]').click();
    await page.getByTestId('listen-settings').getByRole('checkbox', { name: 'Listen in the app' }).check();
    await page.getByRole('navigation').locator('[data-section="chat"]').click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.isVisible())?.focus());
    const started = Date.now();
    await page.getByTestId('listen-button').click();
    const box = page.getByLabel('Message');
    const expected = words(sentences.join(' '));
    const status = page.getByTestId('listening-status');
    let heard: string[] = [];
    let stoppedEarly = false;
    await status.waitFor({ timeout: 10_000 });
    while (Date.now() - started < 60_000) {
      heard = words(await box.inputValue());
      if (heard.length >= expected.length - 1) break;
      // Listening stops when the window is left, as it should.
      if (!(await status.isVisible())) {
        stoppedEarly = true;
        break;
      }
      await page.waitForTimeout(250);
    }
    if (stoppedEarly) {
      console.log('Listening stopped early: the window lost focus. Run the check again without using the Mac meanwhile.');
    }
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (!stoppedEarly) await page.getByTestId('listen-button').click();
    const missing = expected.filter((word) => !heard.includes(word));
    const score = 1 - missing.length / expected.length;
    console.log(`heard in ${seconds} s: ${await box.inputValue()}`);
    console.log(`${Math.round(score * 100)}% of the words were heard${missing.length ? `; missing: ${missing.join(', ')}` : ''}`);
    failed = score < 0.85;
  } finally {
    await app.close();
  }
  return !failed;
}

/** Always listening, with the real wake model: only the words after the phrase reach the chat. */
async function wake(scratch: string): Promise<boolean> {
  const wav = join(scratch, 'wake.wav');
  const aiff = join(scratch, 'wake.aiff');
  execFileSync('say', [
    '-v',
    'Samantha',
    '-o',
    aiff,
    '[[slnc 1500]] The assistant said nothing. [[slnc 2500]] Hey Assistant, remind me to call Priya on Thursday. [[slnc 4000]]',
  ]);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav]);
  const confirm = join(scratch, 'confirm.txt');
  writeFileSync(confirm, 'yes');
  const app = await electron.launch({
    args: [appDir, '--use-mock-keychain', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`],
    cwd: appDir,
    env: { ...launchEnv(scratch, 'wake'), ASSISTANT_E2E_CONFIRM_FILE: confirm },
  });
  try {
    const page = await app.firstWindow();
    await page.locator('[data-testid="core-status"][data-phase="running"]').waitFor({ timeout: 30_000 });
    await page.evaluate(`(async () => {
      globalThis.__heard = [];
      window.assistant.onEvent((topic, payload) => { if (topic === 'host.listen.heard') globalThis.__heard.push(payload); });
      await window.assistant.request('host.settings.setSpeech', { listenInApp: true });
      await window.assistant.request('host.settings.setSpeech', { alwaysListen: true });
    })()`);
    // The window is hidden: always listening does not need it in front.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.isVisible())?.hide());
    const started = Date.now();
    let heard: Array<{ text: string; send: boolean }> = [];
    while (Date.now() - started < 60_000) {
      heard = (await page.evaluate('globalThis.__heard')) as typeof heard;
      if (heard.length > 0) break;
      await page.waitForTimeout(250);
    }
    const first = heard[0];
    console.log(`heard in ${((Date.now() - started) / 1000).toFixed(1)} s: ${JSON.stringify(first ?? null)}`);
    // Only the request, sent at once: nothing of the first sentence and nothing of the phrase.
    const expected = words('remind me to call Priya on Thursday');
    const got = words(first?.text ?? '');
    const score = expected.filter((word) => got.includes(word)).length / expected.length;
    const ok =
      first !== undefined &&
      first.send &&
      !got.includes('hey') &&
      !got.includes('assistant') &&
      !got.includes('nothing') &&
      score >= 0.85;
    console.log(`${Math.round(score * 100)}% of the words were heard`);
    if (!ok) console.log('expected only "remind me to call Priya on Thursday", sent at once');
    return ok;
  } finally {
    await app.close();
  }
}

async function main(): Promise<number> {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'assistant-speech-check-')));
  try {
    // One second of quiet, the sentences with pauses, then a long quiet so the last one ends.
    const wav = join(scratch, 'words.wav');
    const joined = join(scratch, 'joined.aiff');
    execFileSync('say', ['-v', 'Samantha', '-o', joined, `[[slnc 1000]] ${SENTENCES.join(' [[slnc 2500]] ')} [[slnc 4000]]`]);
    execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', joined, wav]);
    console.log('Listening to a Mac voice:');
    const listened = await hear(scratch, 'listen', wav, SENTENCES);

    console.log('The natural voice reads a reply, and listening hears it:');
    const natural = await speakNaturally(scratch);
    console.log(`said: ${natural.said}\nfirst sound ${natural.firstSoundMs} ms after sending`);
    const spoken = await hear(scratch, 'natural', natural.wav, [natural.said]);

    console.log('Always listening hears the wake phrase:');
    const woke = await wake(scratch);

    const ok = listened && spoken && woke;
    console.log(ok ? 'ok' : 'FAIL');
    return ok ? 0 : 1;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
