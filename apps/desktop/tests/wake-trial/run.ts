// Throwaway measurement for features/always-listening.md, step 1.
//
//   npx tsx apps/desktop/tests/wake-trial/run.ts <command> ...
//
// WAKE_MODELS is a folder holding the small Whisper models (whisper-tiny-ONNX
// and the others, q4f16), WAKE_AUDIO a folder of 16 kHz mono WAV recordings.
// The page is built with: npx vite build -c tests/wake-trial/vite.config.mts
//
//   scan <model> <file.wav> [phrase]     every stretch heard, and whether it woke
//   request <model> <file.wav> [cold]    as scan, then the words after a wake read by Whisper medium
//   cost <model> <file.wav> <seconds>    wake mode left running on Chromium's stand-in microphone
//   live <model> <minutes> [phrase]      the real microphone: wakes as they happen (for the owner)
//   memory                               memory with each model loaded, and with medium as well

import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';

const here = import.meta.dirname;
const PHRASE = process.env['WAKE_PHRASE'] ?? 'Hey Assistant';
const MAX_TOKENS = Number(process.env['WAKE_MAX_TOKENS'] ?? '0') || undefined;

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

async function open(extra: string[] = []): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({ args: [join(here, 'main.cjs'), ...extra], env: process.env as Record<string, string> });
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
    const [name, file, third] = args as [string, string, string?];
    const { app, page } = await open();
    try {
      console.log(`loaded ${name} in ${await load(page, model(name))} ms`);
      const options =
        command === 'request'
          ? { model: model(name), phrase: PHRASE, requestModel: 'speech-model', coldRequest: third === 'cold', maxTokens: MAX_TOKENS }
          : { model: model(name), phrase: third ?? PHRASE, maxTokens: MAX_TOKENS };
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
    const { app, page } = await open();
    try {
      await load(page, model(name));
      console.log(`listening for ${minutes} minutes for "${phrase ?? PHRASE}"`);
      const running = page.evaluate(([s, o]) => (globalThis as any).trial.live(s, o), [Number(minutes) * 60, { model: model(name), phrase: phrase ?? PHRASE, maxTokens: MAX_TOKENS }] as const);
      let shown = 0;
      const timer = setInterval(() => {
        void page.evaluate(() => (globalThis as any).liveLog ?? []).then((log: Heard[]) => {
          for (const h of log.slice(shown)) console.log(`${new Date().toLocaleTimeString()} ${h.woke ? 'WAKE' : '    '} ${JSON.stringify(h.text)}`);
          shown = log.length;
        }, () => undefined);
      }, 1000);
      const heard: Heard[] = await running;
      clearInterval(timer);
      console.log(`${heard.length} stretches, ${heard.filter((h) => h.woke).length} woke`);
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
