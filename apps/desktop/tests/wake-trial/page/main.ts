import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { Endpointer, loudness, type Stretch } from '../../../src/listen/endpoint';

/**
 * Throwaway page for step 1 of features/always-listening.md. It cuts sound
 * into stretches exactly as the listening page does, reads each stretch with a
 * small Whisper model, and says whether it begins with the wake phrase. Driven
 * from run.ts through Playwright; nothing here is product code.
 */

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = '/';
env.useBrowserCache = false;
env.useWasmCache = false;
const onnx = env.backends.onnx as { wasm?: { wasmPaths?: string } };
if (onnx.wasm) onnx.wasm.wasmPaths = '/ort/';

const SAMPLE_RATE = 16_000;
const FRAME = 512;
const FRAME_MS = (FRAME / SAMPLE_RATE) * 1000;
const MARGIN_FRAMES = 6;

type Asr = AutomaticSpeechRecognitionPipeline;
const models = new Map<string, Asr>();

async function load(name: string): Promise<number> {
  const started = performance.now();
  const asr = await pipeline('automatic-speech-recognition', name, {
    device: 'webgpu',
    dtype: { encoder_model: 'q4f16', decoder_model_merged: 'q4f16' },
  });
  // One short warm-up, so the first stretch measured is not also the first run.
  await asr(new Float32Array(SAMPLE_RATE), name.endsWith('.en-ONNX') ? {} : { language: 'en', task: 'transcribe' });
  models.set(name, asr);
  return Math.round(performance.now() - started);
}

async function unload(name: string): Promise<void> {
  const asr = models.get(name);
  models.delete(name);
  await asr?.dispose();
}

async function read(name: string, audio: Float32Array, maxTokens?: number): Promise<string> {
  const asr = models.get(name);
  if (!asr) throw new Error(`${name} is not loaded`);
  const options: Record<string, unknown> = name.endsWith('.en-ONNX') ? {} : { language: 'en', task: 'transcribe' };
  // In wake mode only the first words matter, and a small model can repeat a word for seconds.
  if (maxTokens) options['max_new_tokens'] = maxTokens;
  const output = await asr(audio, options);
  return (Array.isArray(output) ? output.map((part) => part.text).join(' ') : output.text).trim();
}

const normal = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[^a-z' ]+/g, ' ')
    .replace(/'/g, '')
    .split(/\s+/)
    .filter(Boolean);

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const kept = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = kept;
    }
  }
  return row[b.length]!;
}

const FILLERS = new Set(['oh', 'um', 'uh', 'so', 'okay', 'ok', 'and']);

/**
 * Whether the text begins with the phrase, allowing small mis-hearings: each
 * word may differ from the phrase's word by a quarter of its letters, so a
 * short word like "hey" must be heard exactly. A filler may come first ("oh,
 * hey assistant"). Returns the words after it, or null.
 */
function wakeOne(text: string, phrase: string, tolerance: number): string[] | null {
  const said = normal(text);
  const target = normal(phrase);
  const from = said.length > 0 && FILLERS.has(said[0]!) && !FILLERS.has(target[0]!) ? 1 : 0;
  if (said.length < from + target.length) return null;
  const matches = target.every(
    (word, index) => distance(said[from + index]!, word) <= Math.floor(word.length * tolerance),
  );
  return matches ? said.slice(from + target.length) : null;
}

/** The phrase, or any of the extra spellings it may be heard as ("he assistant"). */
function wake(text: string, phrase: string, tolerance: number, also: string[] = []): string[] | null {
  for (const each of [phrase, ...also]) {
    const rest = wakeOne(text, each, tolerance);
    if (rest) return rest;
  }
  return null;
}

interface Heard {
  /** Seconds into the sound. */
  at: number;
  seconds: number;
  text: string;
  woke: boolean;
  rest: string;
  /** Time to read the stretch with the small model. */
  ms: number;
  request?: string;
  /** From the end of the stretch to the request's text, medium included. */
  requestMs?: number;
}

interface ScanOptions {
  model: string;
  phrase: string;
  tolerance?: number;
  /** Read the words after a wake again with this model, as the request. */
  requestModel?: string;
  /** Load the request model only when needed, to time a cold start. */
  coldRequest?: boolean;
  /** Most tokens the small model may give for one stretch. */
  maxTokens?: number;
  /** Other spellings that also count as the phrase. */
  also?: string[];
}

/** Cuts sound into stretches and reads them in order, as the listening page does. */
class Scanner {
  private frames: Float32Array[] = [];
  private first = 0;
  private readonly endpointer = new Endpointer({ frameMs: FRAME_MS });
  private queue: Promise<void> = Promise.resolve();
  readonly heard: Heard[] = [];
  private index = 0;

  constructor(private readonly options: ScanOptions) {}

  take(samples: Float32Array): void {
    this.frames.push(samples);
    this.index += 1;
    const stretch = this.endpointer.push(loudness(samples));
    if (stretch) this.cut(stretch);
    else if (!this.endpointer.speaking && this.frames.length > MARGIN_FRAMES) {
      const drop = this.frames.length - MARGIN_FRAMES;
      this.frames.splice(0, drop);
      this.first += drop;
    }
  }

  private cut(stretch: Stretch): void {
    const from = Math.max(this.first, stretch.start - MARGIN_FRAMES);
    const to = Math.min(this.first + this.frames.length - 1, stretch.end + MARGIN_FRAMES);
    const pieces = this.frames.slice(from - this.first, to - this.first + 1);
    this.frames.splice(0, to - this.first + 1);
    this.first = to + 1;
    if (pieces.length === 0) return;
    const audio = new Float32Array(pieces.length * FRAME);
    pieces.forEach((piece, index) => audio.set(piece, index * FRAME));
    const at = (stretch.start * FRAME) / SAMPLE_RATE;
    const ended = performance.now();
    this.queue = this.queue.then(async () => {
      const started = performance.now();
      const text = await read(this.options.model, audio, this.options.maxTokens).catch(() => '');
      const ms = Math.round(performance.now() - started);
      const rest = wake(text, this.options.phrase, this.options.tolerance ?? 0.25, this.options.also);
      const heard: Heard = { at, seconds: audio.length / SAMPLE_RATE, text, woke: rest !== null, rest: (rest ?? []).join(' '), ms };
      const requestModel = this.options.requestModel;
      if (rest && rest.length > 0 && requestModel) {
        if (!models.has(requestModel)) await load(requestModel);
        heard.request = await read(requestModel, audio);
        heard.requestMs = Math.round(performance.now() - ended);
        if (this.options.coldRequest) await unload(requestModel);
      }
      this.heard.push(heard);
    });
  }

  async finish(): Promise<Heard[]> {
    const stretch = this.endpointer.flush();
    if (stretch) this.cut(stretch);
    await this.queue;
    return this.heard;
  }
}

function samplesOf(wav: ArrayBuffer): Float32Array {
  const view = new DataView(wav);
  // Find the data chunk; the driver writes plain 16-bit mono at 16 kHz.
  let at = 12;
  while (at < view.byteLength - 8) {
    const id = String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
    const size = view.getUint32(at + 4, true);
    if (id === 'data') {
      const out = new Float32Array(size / 2);
      for (let i = 0; i < out.length; i += 1) out[i] = view.getInt16(at + 8 + i * 2, true) / 32768;
      return out;
    }
    at += 8 + size;
  }
  throw new Error('no data chunk');
}

/** Reads a whole recording as fast as the models go. */
async function scan(url: string, options: ScanOptions): Promise<Heard[]> {
  const samples = samplesOf(await (await fetch(url)).arrayBuffer());
  const scanner = new Scanner(options);
  for (let at = 0; at + FRAME <= samples.length; at += FRAME) scanner.take(samples.subarray(at, at + FRAME).slice());
  return scanner.finish();
}

/** Listens to the microphone (or Chromium's stand-in) in real time for a while. */
async function live(seconds: number, options: ScanOptions & { record?: boolean }): Promise<Heard[]> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    video: false,
  });
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  const source = context.createMediaStreamSource(stream);
  const node = context.createScriptProcessor(FRAME, 1, 1);
  const scanner = new Scanner(options);
  const log = (globalThis as unknown as { liveLog: Heard[] }).liveLog = scanner.heard;
  recorded = [];
  node.onaudioprocess = (event) => {
    const frame = new Float32Array(event.inputBuffer.getChannelData(0));
    if (options.record) recorded.push(frame);
    scanner.take(frame);
  };
  source.connect(node);
  node.connect(context.destination);
  await context.resume();
  await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  node.onaudioprocess = null;
  node.disconnect();
  for (const track of stream.getTracks()) track.stop();
  await context.close();
  await scanner.finish();
  return log;
}

/** What the microphone gave since the last call, as 16-bit samples in base64, for the driver to save. */
let recorded: Float32Array[] = [];
function takeAudio(): string {
  const frames = recorded;
  recorded = [];
  const bytes = new Uint8Array(frames.length * FRAME * 2);
  const view = new DataView(bytes.buffer);
  frames.forEach((frame, f) =>
    frame.forEach((sample, i) => view.setInt16((f * FRAME + i) * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true)),
  );
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

Object.assign(globalThis, { trial: { load, unload, scan, live, wake, takeAudio } });
document.title = 'ready';
