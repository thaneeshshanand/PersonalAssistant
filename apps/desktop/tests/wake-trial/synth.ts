// Makes the wake trial's recordings with the Mac's own voices, into WAKE_AUDIO:
//   npx tsx apps/desktop/tests/wake-trial/synth.ts
//
// These stand in for the owner's voice and room only roughly. The by-ear runs
// (an hour of real talk and television, fifty real tries) are the owner's.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const RATE = 16_000;
const out = process.env['WAKE_AUDIO'];
if (!out) throw new Error('Set WAKE_AUDIO');
const repo = join(import.meta.dirname, '..', '..', '..', '..');
const work = mkdtempSync(join(tmpdir(), 'wake-synth-'));

// Ordinary-sounding voices only; the novelty voices are left out.
const VOICES = [
  'Samantha', 'Daniel', 'Karen', 'Moira', 'Rishi', 'Tessa', 'Fred', 'Albert', 'Kathy', 'Ralph', 'Aman', 'Tara',
  'Eddy (English (UK))', 'Flo (English (US))', 'Reed (English (UK))', 'Sandy (English (US))', 'Shelley (English (UK))',
  'Rocko (English (US))', 'Grandma (English (US))', 'Grandpa (English (UK))',
];

function readWav(file: string): Float32Array {
  const bytes = readFileSync(file);
  let at = 12;
  while (at < bytes.length - 8) {
    const id = bytes.toString('ascii', at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    if (id === 'data') {
      const samples = new Float32Array(size / 2);
      for (let i = 0; i < samples.length; i += 1) samples[i] = bytes.readInt16LE(at + 8 + i * 2) / 32768;
      return samples;
    }
    at += 8 + size + (size % 2);
  }
  throw new Error(`no data in ${file}`);
}

function writeWav(file: string, samples: Float32Array): void {
  const bytes = Buffer.alloc(44 + samples.length * 2);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(36 + samples.length * 2, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(RATE, 24);
  bytes.writeUInt32LE(RATE * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i += 1) bytes.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i]!)) * 32767), 44 + i * 2);
  writeFileSync(file, bytes);
}

let made = 0;
function speak(text: string, voice: string, rate: number): Float32Array {
  made += 1;
  const aiff = join(work, `${made}.aiff`);
  const wav = join(work, `${made}.wav`);
  const input = join(work, `${made}.txt`);
  writeFileSync(input, text);
  execFileSync('say', ['-v', voice, '-r', String(rate), '-o', aiff, '-f', input]);
  rmSync(input);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', `LEI16@${RATE}`, '-c', '1', aiff, wav]);
  const samples = readWav(wav);
  rmSync(aiff);
  rmSync(wav);
  return samples;
}

const quiet = (seconds: number): Float32Array => new Float32Array(Math.round(seconds * RATE));

function join_(parts: Float32Array[]): Float32Array {
  const all = new Float32Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

/** Across a room: much quieter, with echoes off the walls and the room's own hum. */
function far(samples: Float32Array, db = -24): Float32Array {
  const gain = 10 ** (db / 20);
  const taps = [
    { delay: 0.011, level: 0.6 },
    { delay: 0.023, level: 0.45 },
    { delay: 0.041, level: 0.3 },
    { delay: 0.067, level: 0.2 },
    { delay: 0.097, level: 0.12 },
  ];
  const result = new Float32Array(samples.length);
  let noise = 0;
  let seed = 12345;
  for (let i = 0; i < samples.length; i += 1) {
    let value = samples[i]!;
    for (const tap of taps) {
      const from = i - Math.round(tap.delay * RATE);
      if (from >= 0) value += samples[from]! * tap.level;
    }
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    // Low hum: white noise smoothed, about -55 dB.
    noise = noise * 0.97 + ((seed / 0x7fffffff) * 2 - 1) * 0.03;
    result[i] = value * gain + noise * 0.05;
  }
  return result;
}

const REQUESTS = [
  'add buy milk to my todo list',
  'what is on my calendar tomorrow',
  'remind me to call the dentist at four',
  'when is my sister\'s birthday',
  'add a todo to renew the car insurance',
  'what do I have on Friday',
  'remind me to water the plants tonight',
  'add eggs and bread to my list',
  'what time is my meeting with Sam',
  'move the dentist to Thursday',
];

// Fifty tries: half the phrase alone, half with a request after it.
function wakes(phrase = 'Hey Assistant'): Float32Array {
  const parts: Float32Array[] = [quiet(1)];
  for (let i = 0; i < 50; i += 1) {
    const voice = VOICES[i % VOICES.length]!;
    const rate = 160 + ((i * 37) % 70);
    const text = i % 2 === 0 ? `${phrase}.` : `${phrase}, ${REQUESTS[i % REQUESTS.length]}.`;
    parts.push(speak(text, voice, rate), quiet(3));
  }
  return join_(parts);
}

// Things that sound a little like the phrase, or start like it.
const NEAR = [
  'Hey, assistance is on its way.', 'Hey, a system update is ready.', 'Hey sister, how are you?',
  'Hey, I am the assistant here.', 'The assistant said no.', 'Hey, assist him with that.', 'Hey Siri, what time is it?',
  'Hey Alexa, play some music.', 'Okay Google, set a timer.', 'Hey, is this tent waterproof?', 'Hey, a sister of mine called.',
  'Hey, Sistine Chapel tickets are sold out.', 'Hey, insistent people annoy me.', 'Hey you, come here.', 'Hey, a cyst is nothing.',
  'Say assistant three times.', 'My assistant is on holiday.', 'Hey, is that the assistant manager?', 'Hay is for horses.',
  'Hey, assistants were hired today.', 'A distant bell was ringing.', 'Hey, persistent rain all week.', 'Hey there, stranger.',
  'Hey, a cystic fibrosis charity.', 'Hey, are you listening?', 'Hey, resistance is futile.', 'Hey, this tan is fake.',
  'Hey, a citizen asked.', 'Hey, Sis, dinner is ready.', 'Hey, so what is the plan?',
];
function nearMisses(): Float32Array {
  const parts: Float32Array[] = [quiet(1)];
  NEAR.forEach((text, i) => {
    for (const voice of [VOICES[i % VOICES.length]!, VOICES[(i + 7) % VOICES.length]!]) parts.push(speak(text, voice, 180), quiet(2.5));
  });
  return join_(parts);
}

// About an hour of ordinary prose from the repository's own documents, a
// different voice each paragraph, a pause between paragraphs as between speakers.
function talk(seconds: number): Float32Array {
  const files = ['docs/DECISIONS.md', 'docs/SECURITY.md', 'docs/ARCHITECTURE.md', 'docs/ROADMAP.md', 'README.md'];
  const paragraphs = files
    .flatMap((file) => readFileSync(join(repo, file), 'utf8').split(/\n\s*\n/))
    .map((p) => p.replace(/```[\s\S]*?```/g, ' ').replace(/[#*`|>_\[\]()]/g, ' ').replace(/https?:\S+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((p) => p.split(' ').length >= 12);
  const parts: Float32Array[] = [quiet(1)];
  let length = 0;
  for (let i = 0; length < seconds * RATE && i < paragraphs.length; i += 1) {
    const piece = speak(paragraphs[i]!.slice(0, 1200), VOICES[(i * 3) % VOICES.length]!, 170 + ((i * 13) % 40));
    parts.push(piece, quiet(1.5 + (i % 3) * 0.5));
    length += piece.length + 2 * RATE;
  }
  return join_(parts);
}

const only = process.env['WAKE_SYNTH'];
try {
  if (only === 'room') {
    // Across an ordinary room: quieter by about 14 dB, the same echoes.
    writeWav(join(out, 'wakes-room.wav'), far(readWav(join(out, 'wakes-near.wav')), -14));
    writeWav(join(out, 'near-misses-room.wav'), far(readWav(join(out, 'near-misses.wav')), -14));
    process.exit(0);
  }
  if (only === 'phrase') {
    const phrase = process.env['WAKE_PHRASE'] ?? 'Hey Assistant';
    const slug = phrase.toLowerCase().replace(/[^a-z]+/g, '-');
    const w = wakes(phrase);
    writeWav(join(out, `wakes-${slug}.wav`), w);
    writeWav(join(out, `wakes-${slug}-room.wav`), far(w, -14));
    process.exit(0);
  }
  const w = wakes();
  writeWav(join(out, 'wakes-near.wav'), w);
  writeWav(join(out, 'wakes-far.wav'), far(w));
  const n = nearMisses();
  writeWav(join(out, 'near-misses.wav'), n);
  writeWav(join(out, 'near-misses-far.wav'), far(n));
  const t = talk(3600);
  writeWav(join(out, 'talk.wav'), t);
  console.log(`wakes ${(w.length / RATE / 60).toFixed(1)} min, near misses ${(n.length / RATE / 60).toFixed(1)} min, talk ${(t.length / RATE / 60).toFixed(1)} min`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
