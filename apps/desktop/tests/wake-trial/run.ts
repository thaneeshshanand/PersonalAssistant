// Throwaway measurement for features/always-listening.md, step 1.
//
//   npx tsx apps/desktop/tests/wake-trial/run.ts <command> ...
//
// WAKE_MODELS is a folder holding the small Whisper models (whisper-tiny-ONNX
// and the others, q4f16), WAKE_AUDIO a folder of 16 kHz mono WAV recordings.
// The page is built with: npx vite build -c tests/wake-trial/vite.config.mts
//
//   scan <model> <file.wav> [phrase]     every stretch heard, and whether it woke (a path to a file anywhere works too)
//   request <model> <file.wav> [cold]    as scan, then the words after a wake read by Whisper medium
//   cost <model> <file.wav> <seconds>    wake mode left running on Chromium's stand-in microphone
//   live <model> <minutes> [phrase]      the real microphone: wakes as they happen (for the owner).
//                                        What it hears is also saved to voice/ in the repository,
//                                        which git ignores, so it can be scanned again; WAKE_NO_RECORD=1 to not.
//
// WAKE_ALSO="he assistant,hay assistant" makes other spellings count as the phrase too.
//   memory                               memory with each model loaded, and with medium as well

import { execFileSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';

const here = import.meta.dirname;
const PHRASE = process.env['WAKE_PHRASE'] ?? 'Hey Assistant';
const MAX_TOKENS = Number(process.env['WAKE_MAX_TOKENS'] ?? '0') || undefined;
const ALSO = (process.env['WAKE_ALSO'] ?? '').split(',').map((p) => p.trim()).filter(Boolean);
const VOICE = join(here, '..', '..', '..', '..', 'voice');

/** A WAV file written as the sound arrives; the sizes are put in at the end. */
function recorder(): { add(base64: string): void; close(): string } {
  mkdirSync(VOICE, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const file = join(VOICE, `wake-trial-${stamp}.wav`);
  const fd = openSync(file, 'w');
  writeSync(fd, Buffer.alloc(44));
  let size = 0;
  return {
    add(base64) {
      const bytes = Buffer.from(base64, 'base64');
      writeSync(fd, bytes);
      size += bytes.length;
    },
    close() {
      const head = Buffer.alloc(44);
      head.write('RIFF', 0);
      head.writeUInt32LE(36 + size, 4);
      head.write('WAVEfmt ', 8);
      head.writeUInt32LE(16, 16);
      head.writeUInt16LE(1, 20);
      head.writeUInt16LE(1, 22);
      head.writeUInt32LE(16_000, 24);
      head.writeUInt32LE(32_000, 28);
      head.writeUInt16LE(2, 32);
      head.writeUInt16LE(16, 34);
      head.write('data', 36);
      head.writeUInt32LE(size, 40);
      writeSync(fd, head, 0, 44, 0);
      closeSync(fd);
      return file;
    },
  };
}

interface Heard {
  at: number;
  seconds: number;
  text: string;
  woke: boolean;
  rest: string;
  ms: number;
  request?: string;
  requestMs?: number;
}

async function open(extra: string[] = [], env: Record<string, string> = {}): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({ args: [join(here, 'main.cjs'), ...extra], env: { ...(process.env as Record<string, string>), ...env } });
  const page = await app.firstWindow();
  await page.waitForFunction(() => document.title === 'ready', null, { timeout: 30_000 });
  return { app, page };
}

const model = (name: string): string => `models/${name}`;

async function load(page: Page, name: string): Promise<number> {
  return page.evaluate((id) => (globalThis as any).trial.load(id), name);
}

/** Every process of the app: memory in MB and processor in percent of one core. */
async function metrics(app: ElectronApplication): Promise<{ mb: number; cpu: number; byType: Record<string, number> }> {
  const list = await app.evaluate(({ app: electronApp }) =>
    electronApp.getAppMetrics().map((m) => ({ type: m.type, kb: m.memory.workingSetSize, cpu: m.cpu.percentCPUUsage, pid: m.pid })),
  );
  const byType: Record<string, number> = {};
  for (const m of list) byType[m.type] = Math.round(((byType[m.type] ?? 0) + m.kb / 1024) * 10) / 10;
  return {
    mb: Math.round(list.reduce((sum, m) => sum + m.kb, 0) / 1024),
    cpu: Math.round(list.reduce((sum, m) => sum + m.cpu, 0) * 10) / 10,
    byType,
  };
}

/** macOS's footprint for each process, which counts graphics memory too, in MB. */
async function footprint(app: ElectronApplication): Promise<number> {
  const procs = await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type })));
  const pids = procs.map((p) => p.pid);
  let total = 0;
  const parts: string[] = [];
  for (const pid of pids) {
    try {
      const out = execFileSync('footprint', ['-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const match = /Footprint:\s+([\d.]+)\s+(KB|MB|GB)/.exec(out);
      if (match) {
        const mb = Number(match[1]) * (match[2] === 'GB' ? 1024 : match[2] === 'KB' ? 1 / 1024 : 1);
        total += mb;
        parts.push(`${procs.find((p) => p.pid === pid)?.type}:${Math.round(mb)}`);
      }
    } catch {
      // A process that has gone.
    }
  }
  if (process.env['WAKE_PARTS']) console.log('  ', parts.join(' '));
  return Math.round(total);
}

/** Energy impact as Activity Monitor shows it, summed over the app's processes. */
async function energy(app: ElectronApplication): Promise<number> {
  const pids = await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().map((m) => m.pid));
  const out = execFileSync('top', ['-l', '2', '-s', '5', '-stats', 'pid,power', '-pid', String(pids[0]), ...pids.slice(1).flatMap((p) => ['-pid', String(p)])], { encoding: 'utf8' });
  // The second sample is the one measured over the interval.
  const second = out.split(/^Processes:/m).at(-1) ?? '';
  let sum = 0;
  for (const line of second.split('\n')) {
    const match = /^\s*(\d+)\s+([\d.]+)\s*$/.exec(line);
    if (match && pids.includes(Number(match[1]))) sum += Number(match[2]);
  }
  return Math.round(sum * 10) / 10;
}

function summary(heard: Heard[]): void {
  for (const h of heard) {
    console.log(`${h.at.toFixed(1).padStart(7)}s ${h.seconds.toFixed(1).padStart(5)}s ${String(h.ms).padStart(5)}ms ${h.woke ? 'WAKE' : '    '} ${JSON.stringify(h.text)}${h.request !== undefined ? ` -> ${JSON.stringify(h.request)} in ${h.requestMs} ms` : ''}`);
  }
  const ms = heard.map((h) => h.ms).sort((a, b) => a - b);
  console.log(`${heard.length} stretches, ${heard.filter((h) => h.woke).length} woke; reading took median ${ms[Math.floor(ms.length / 2)] ?? 0} ms, longest ${ms.at(-1) ?? 0} ms`);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  const audio = (name: string): string => `app://trial/audio/${name}`;
  if (command === 'scan' || command === 'request') {
    const [name, given, third] = args as [string, string, string?];
    // A path names its own folder; a bare name is in WAKE_AUDIO.
    const file = given.includes('/') ? basename(given) : given;
    const { app, page } = await open([], given.includes('/') ? { WAKE_AUDIO: dirname(resolve(given)) } : {});
    try {
      console.log(`loaded ${name} in ${await load(page, model(name))} ms`);
      const options =
        command === 'request'
          ? { model: model(name), phrase: PHRASE, requestModel: 'speech-model', coldRequest: third === 'cold', maxTokens: MAX_TOKENS, also: ALSO }
          : { model: model(name), phrase: third ?? PHRASE, maxTokens: MAX_TOKENS, also: ALSO };
      const heard: Heard[] = await page.evaluate(([url, o]) => (globalThis as any).trial.scan(url, o), [audio(file), options] as const);
      summary(heard);
      if (process.env['WAKE_JSON']) console.log(JSON.stringify(heard));
    } finally {
      await app.close();
    }
  } else if (command === 'cost') {
    const [name, file, seconds] = args as [string, string, string];
    const wav = join(process.env['WAKE_AUDIO'] ?? '', file);
    const { app, page } = await open(['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`]);
    try {
      await load(page, model(name));
      await page.waitForTimeout(3000);
      console.log('idle, model loaded:', await metrics(app), 'energy', await energy(app));
      const running = page.evaluate(([s, o]) => (globalThis as any).trial.live(s, o), [Number(seconds), { model: model(name), phrase: PHRASE, maxTokens: MAX_TOKENS }] as const);
      const samples: { cpu: number; energy: number }[] = [];
      const until = Date.now() + Number(seconds) * 1000 - 8000;
      await page.waitForTimeout(3000);
      while (Date.now() < until) {
        const m = await metrics(app);
        const e = await energy(app);
        samples.push({ cpu: m.cpu, energy: e });
        console.log(`listening: cpu ${m.cpu}% energy ${e} memory ${m.mb} MB`);
      }
      const heard: Heard[] = await running;
      const avg = (k: 'cpu' | 'energy'): number => Math.round((samples.reduce((s, x) => s + x[k], 0) / samples.length) * 10) / 10;
      console.log(`average while listening: cpu ${avg('cpu')}%, energy ${avg('energy')}; ${heard.length} stretches, ${heard.filter((h) => h.woke).length} woke`);
    } finally {
      await app.close();
    }
  } else if (command === 'live') {
    const [name, minutes, phrase] = args as [string, string, string?];
    // For checking the trial itself: a recording played as the microphone.
    const fake = process.env['WAKE_FAKE_MIC'];
    const { app, page } = await open(fake ? ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${resolve(fake)}`] : []);
    try {
      await load(page, model(name));
      console.log(`listening for ${minutes} minutes for "${phrase ?? PHRASE}"`);
      const recording = process.env['WAKE_NO_RECORD'] ? null : recorder();
      // Stopped with Ctrl-C, the recording is still finished properly.
      if (recording) {
        process.once('SIGINT', () => {
          console.log(`\nstopped; what was heard is in ${recording.close()}`);
          process.exit(130);
        });
      }
      const running = page.evaluate(([s, o]) => (globalThis as any).trial.live(s, o), [Number(minutes) * 60, { model: model(name), phrase: phrase ?? PHRASE, maxTokens: MAX_TOKENS, also: ALSO, record: recording !== null }] as const);
      let shown = 0;
      const show = (log: Heard[]): void => {
        for (const h of log.slice(shown)) console.log(`${new Date().toLocaleTimeString()} ${h.woke ? 'WAKE' : '    '} ${JSON.stringify(h.text)}`);
        shown = log.length;
      };
      const save = async (): Promise<void> => {
        if (recording) recording.add(await page.evaluate(() => (globalThis as any).trial.takeAudio()));
      };
      let busy = false;
      const timer = setInterval(() => {
        if (busy) return;
        busy = true;
        void Promise.all([page.evaluate(() => (globalThis as any).liveLog ?? []).then(show), save()])
          .catch(() => undefined)
          .finally(() => (busy = false));
      }, 1000);
      const heard: Heard[] = await running;
      clearInterval(timer);
      while (busy) await new Promise((r) => setTimeout(r, 50));
      await save();
      show(heard);
      console.log(`${heard.length} stretches, ${heard.filter((h) => h.woke).length} woke`);
      if (recording) console.log(`what was heard is in ${recording.close()}; scan it again with: run.ts scan ${name} <that file>`);
    } finally {
      await app.close();
    }
  } else if (command === 'memory') {
    for (const name of ['whisper-tiny-ONNX', 'whisper-base-ONNX', 'whisper-tiny.en-ONNX', 'whisper-base.en-ONNX']) {
      const { app, page } = await open();
      try {
        const before = await footprint(app);
        await load(page, model(name));
        await page.waitForTimeout(2000);
        const small = await footprint(app);
        await load(page, 'speech-model');
        await page.waitForTimeout(2000);
        const both = await footprint(app);
        await page.evaluate(() => (globalThis as any).trial.unload('speech-model'));
        await page.waitForTimeout(3000);
        const after = await footprint(app);
        console.log(`${name}: empty ${before} MB, small loaded ${small} MB, with medium ${both} MB, medium let go ${after} MB`);
      } finally {
        await app.close();
      }
    }
  } else {
    console.log('commands: scan, request, cost, live, memory');
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
