// Measures listening on your own voice (D-103). Throwaway: not shipped, not on GitHub.
//
//   npx vite build -c apps/desktop/tests/listen-trial/vite.config.mts     (once, and after changing src/listen)
//   npx tsx apps/desktop/tests/listen-trial/run.ts <command> ...
//
//   record <mic> [agc] [ns]    Read the set aloud, one sentence at a time, into voice/listen-set/<mic>/.
//                              <mic> is your name for the microphone in use: "mac", "airpods".
//                              macOS decides which microphone that is (System Settings, Sound, Input).
//                              "agc" and "ns" switch on gain control and noise suppression, to compare.
//                              Sentences already recorded are skipped; "again=3,7" records those again.
//   score <mic> [key=value]    Reads every recording as the app would and counts the words wrong.
//                              margin=12 quiet=1200 above=15 floor=-45 minSpeech=300 max=25000 try
//                              another way of cutting; only=3,7 reads just those; label=name names the
//                              result kept in voice/listen-set/results/.
//                              words=names shows the model the set's own names (also=todo,todos adds
//                              more); words=a,b shows just those; earlier shows it the stretch before.
//   words                      How many sentences, words and names the set has.
//
// The set is voice/listen-set/sentences.txt, copied from sentences.example.txt the
// first time. Put your own names in it before recording. LISTEN_SET names another folder.

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { parseLine, score, total, type Score, type Totals } from './score';

const here = import.meta.dirname;
const SET = resolve(process.env['LISTEN_SET'] ?? join(here, '..', '..', '..', '..', 'voice', 'listen-set'));
const SENTENCES = join(SET, 'sentences.txt');

interface Stretch {
  at: number;
  seconds: number;
  text: string;
  ms: number;
}
/** What the trial page offers; see page/main.ts. */
interface Trial {
  load(): Promise<number>;
  read(url: string, options: { cut?: Record<string, number>; words?: string[]; earlier?: boolean }): Promise<Stretch[]>;
  open(sound: { autoGainControl?: boolean; noiseSuppression?: boolean }): Promise<string>;
  begin(): void;
  end(): string;
  close(): Promise<void>;
}
const trial = (): Trial => (globalThis as unknown as { trial: Trial }).trial;

function sentences(): { text: string; names: string[] }[] {
  if (!existsSync(SENTENCES)) {
    mkdirSync(SET, { recursive: true });
    copyFileSync(join(here, 'sentences.example.txt'), SENTENCES);
    console.log(`The set was copied to ${SENTENCES}.\nPut your own names in the braces there, then run this again.`);
    process.exit(0);
  }
  return readFileSync(SENTENCES, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map(parseLine);
}

const fileOf = (mic: string, index: number): string => join(SET, mic, `${String(index + 1).padStart(2, '0')}.wav`);

/** 16-bit mono samples at 16 kHz, as a WAV file. */
function writeWav(file: string, pcm: Buffer): void {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(16_000, 24);
  head.writeUInt32LE(32_000, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(pcm.length, 40);
  writeFileSync(file, Buffer.concat([head, pcm]));
}

async function open(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [join(here, 'main.cjs')],
    env: { ...(process.env as Record<string, string>), LISTEN_SET: SET },
  });
  const page = await app.firstWindow();
  await page.waitForFunction("document.title === 'ready'", null, { timeout: 30_000 });
  return { app, page };
}

const numbers = (value: string | undefined): Set<number> =>
  new Set((value ?? '').split(',').map((part) => Number(part.trim())).filter((n) => Number.isInteger(n) && n > 0));

/** key=value arguments, and bare words as flags. */
function parse(args: string[]): { values: Record<string, string>; flags: Set<string> } {
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  for (const arg of args) {
    const at = arg.indexOf('=');
    if (at > 0) values[arg.slice(0, at)] = arg.slice(at + 1);
    else flags.add(arg);
  }
  return { values, flags };
}

async function record(mic: string, args: string[]): Promise<void> {
  const set = sentences();
  const { values, flags } = parse(args);
  const again = numbers(values['again']);
  mkdirSync(join(SET, mic), { recursive: true });
  const todo = set.map((_, index) => index).filter((index) => again.has(index + 1) || !existsSync(fileOf(mic, index)));
  if (todo.length === 0) {
    console.log(`All ${set.length} sentences are recorded for "${mic}". Use again=3,7 to record some again.`);
    return;
  }
  const sound = { autoGainControl: flags.has('agc'), noiseSuppression: flags.has('ns') };
  const { app, page } = await open();
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log(`${todo.length} of ${set.length} sentences to record for "${mic}".`);
    console.log('For each: press Return, read it aloud as you would say it to the app, press Return again.');
    console.log('Then Return keeps it, r records it again, q stops for now.');
    // Held open for the whole run: a headset gives nothing for a moment each time it is opened.
    const label = await page.evaluate((s) => (globalThis as unknown as { trial: Trial }).trial.open(s), sound);
    console.log(`Microphone: ${label || 'unnamed'}. It is open and ready.\n`);
    for (let at = 0; at < todo.length; ) {
      const index = todo[at]!;
      console.log(`\n${index + 1} of ${set.length}:  ${set[index]!.text}`);
      await ask.question('  Return to start ');
      await page.evaluate(() => (globalThis as unknown as { trial: Trial }).trial.begin());
      await ask.question('  recording; Return when you have finished ');
      const pcm = Buffer.from(await page.evaluate(() => (globalThis as unknown as { trial: Trial }).trial.end()), 'base64');
      const answer = (await ask.question(`  ${(pcm.length / 32_000).toFixed(1)} s. Return to keep, r to redo, q to stop `)).trim().toLowerCase();
      if (answer === 'r') continue;
      writeWav(fileOf(mic, index), pcm);
      if (answer === 'q') break;
      at += 1;
    }
  } finally {
    ask.close();
    await page.evaluate(() => (globalThis as unknown as { trial: Trial }).trial.close()).catch(() => undefined);
    await app.close();
  }
  console.log(`\nRecordings are in ${join(SET, mic)}. Score them with: run.ts score ${mic}`);
}

const CUT_KEYS: Record<string, string> = {
  margin: 'marginFrames',
  quiet: 'quietMs',
  above: 'aboveQuietDb',
  floor: 'floorDb',
  minSpeech: 'minSpeechMs',
  max: 'maxStretchMs',
};

const percent = (part: number, whole: number): string => (whole === 0 ? '0' : ((part / whole) * 100).toFixed(1));

function report(totals: Totals): string {
  return [
    `${totals.wrong} of ${totals.words} words wrong (${percent(totals.wrong, totals.words)}%)`,
    `  names wrong or missing   ${totals.namesWrong} of ${totals.names}`,
    `  ordinary words wrong     ${totals.ordinaryWrong}`,
    `  words not heard at all   ${totals.missing}`,
    `  words never said         ${totals.extra}`,
    `  first or last word lost  ${totals.atEdge}`,
  ].join('\n');
}

async function scoreSet(mic: string, args: string[]): Promise<void> {
  const set = sentences();
  const { values, flags } = parse(args);
  const only = numbers(values['only']);
  // words=names shows the model the set's own names; words=a,b,c shows those words.
  const given = values['words'];
  const words = given === undefined ? [] : given === 'names' ? [...new Set(set.flatMap((line) => line.names))] : given.split(',').map((w) => w.trim()).filter(Boolean);
  if (given === 'names' && values['also']) words.push(...values['also'].split(',').map((w) => w.trim()).filter(Boolean));
  const earlier = flags.has('earlier');
  const cut: Record<string, number> = {};
  for (const [key, option] of Object.entries(CUT_KEYS)) {
    if (values[key] !== undefined && Number.isFinite(Number(values[key]))) cut[option] = Number(values[key]);
  }
  const indexes = set.map((_, index) => index).filter((index) => (only.size === 0 || only.has(index + 1)) && existsSync(fileOf(mic, index)));
  if (indexes.length === 0) {
    console.log(`No recordings for "${mic}" in ${join(SET, mic)}. Make them with: run.ts record ${mic}`);
    return;
  }
  const { app, page } = await open();
  const scores: Score[] = [];
  const lines: { sentence: number; said: string; heard: string; stretches: Stretch[]; score: Score }[] = [];
  try {
    const loaded = await page.evaluate(() => (globalThis as unknown as { trial: Trial }).trial.load());
    console.log(`model loaded in ${loaded} ms; cutting: ${Object.keys(cut).length === 0 ? 'as the app does' : JSON.stringify(cut)}`);
    console.log(`shown to the model: ${words.length === 0 ? 'no words' : words.join(', ')}${earlier ? '; and the stretch before' : ''}\n`);
    for (const index of indexes) {
      const url = `app://trial/audio/${encodeURIComponent(mic)}/${String(index + 1).padStart(2, '0')}.wav`;
      const stretches = await page.evaluate(([u, c, w, e]) => (globalThis as unknown as { trial: Trial }).trial.read(u, { cut: c, words: w, earlier: e }), [url, cut, words, earlier] as const);
      const heard = stretches.map((stretch) => stretch.text).join(' ');
      const result = score(set[index]!.text, heard, set[index]!.names);
      scores.push(result);
      lines.push({ sentence: index + 1, said: set[index]!.text, heard, stretches, score: result });
      if (result.slips.length > 0) {
        console.log(`${String(index + 1).padStart(2)}  said:  ${set[index]!.text}`);
        console.log(`    heard: ${heard}${stretches.length > 1 ? `   [${stretches.length} stretches]` : ''}`);
        for (const slip of result.slips) {
          const what = slip.kind === 'wrong' ? `${slip.said} -> ${slip.heard}` : slip.kind === 'missing' ? `${slip.said} -> (nothing)` : `(nothing) -> ${slip.heard}`;
          const marks = slip.kind === 'extra' ? '' : `${slip.name ? ' name' : ''}${slip.edge ? ' edge' : ''}`;
          console.log(`      ${what}${marks ? `  [${marks.trim()}]` : ''}`);
        }
      }
    }
  } finally {
    await app.close();
  }
  const totals = total(scores);
  const times = lines.flatMap((line) => line.stretches.map((stretch) => stretch.ms)).sort((a, b) => a - b);
  console.log(`\n${mic}: ${indexes.length} sentences, ${lines.filter((line) => line.score.slips.length === 0).length} heard exactly`);
  console.log(report(totals));
  console.log(`  model time per stretch   median ${times[Math.floor(times.length / 2)] ?? 0} ms, longest ${times.at(-1) ?? 0} ms`);
  const results = join(SET, 'results');
  mkdirSync(results, { recursive: true });
  const made = [...Object.entries(cut).map(([k, v]) => `${k}${v}`), ...(words.length > 0 ? ['words'] : []), ...(earlier ? ['earlier'] : [])];
  const name = `${mic}-${values['label'] ?? (made.length === 0 ? 'app' : made.join('-'))}.json`;
  writeFileSync(join(results, name), JSON.stringify({ mic, cut, words, earlier, totals, lines }, null, 2));
  console.log(`\nkept in ${join(results, name)}`);
}

async function main(): Promise<void> {
  const [command, mic, ...args] = process.argv.slice(2);
  if (command === 'words') {
    const set = sentences();
    const totals = total(set.map((line) => score(line.text, line.text, line.names)));
    console.log(`${set.length} sentences, ${totals.words} words, ${totals.names} of them names`);
  } else if (command === 'record' && mic && /^[a-z0-9-]+$/.test(mic)) {
    await record(mic, args);
  } else if (command === 'score' && mic && /^[a-z0-9-]+$/.test(mic)) {
    await scoreSet(mic, args);
  } else {
    console.log('commands: record <mic> [agc] [ns] [again=3,7], score <mic> [key=value ...], words\n<mic> is a short name of your own in small letters: mac, airpods');
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    // Ctrl-C at a question: what was kept so far stays, and the next run carries on from there.
    if ((error as { code?: string } | null)?.code === 'ABORT_ERR') {
      console.log('\nStopped. Sentences already kept are saved; run the same command to carry on.');
      process.exit(130);
    }
    console.error(error);
    process.exit(1);
  },
);
