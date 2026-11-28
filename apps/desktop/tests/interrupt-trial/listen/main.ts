import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { Cutter, type CutOptions } from '../../../src/listen/cut';
import { loudness } from '../../../src/listen/endpoint';
import { matchInterrupt } from '../../../src/listen/interrupt';
import { readInterrupt } from '../../../src/listen/interrupt-read';
import { readSpeech } from '../../../src/listen/read';

/**
 * Throwaway page for the interrupt trial (D-124). It listens as the listening
 * page does in interrupt mode: the same microphone settings, the same cutting,
 * the same wake model and the same match. It says what every stretch was read
 * as, which the app itself never does. Driven from run.cjs.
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
const TOKENS = 24;

let asr: AutomaticSpeechRecognitionPipeline | null = null;
/** Words the model is told to expect, to see what that does to stop words. */
let hint: string[] = [];

async function load(model = 'wake-model', words: string[] = []): Promise<void> {
  asr = await pipeline('automatic-speech-recognition', model, {
    device: 'webgpu',
    dtype: { encoder_model: 'q4f16', decoder_model_merged: 'q4f16' },
  });
  hint = words;
  await readSpeech(asr, new Float32Array(SAMPLE_RATE), { language: 'en', maxNewTokens: TOKENS });
}

/** As the app reads: what stopped the reply, or else the plain text for the record. With a hint given, the old single read. */
async function read(model: AutomaticSpeechRecognitionPipeline, audio: Float32Array, phrase: string | null): Promise<string> {
  try {
    if (hint.length > 0) return await readSpeech(model, audio, { language: 'en', maxNewTokens: TOKENS, words: hint });
    const stop = await readInterrupt(model, audio, 'en', { phrase, english: true }, TOKENS);
    return stop ?? (await readSpeech(model, audio, { language: 'en', maxNewTokens: TOKENS }));
  } catch {
    return '?';
  }
}

interface Heard {
  /** When the stretch began and ended, and when its text was ready: clock time in milliseconds. */
  from: number;
  to: number;
  ready: number;
  text: string;
  stop: boolean;
}

interface Options {
  seconds: number;
  echo: boolean;
  cut: Partial<CutOptions>;
  phrase: string | null;
}

let recorded: Float32Array[] = [];

async function listen(options: Options): Promise<{ began: number; heard: Heard[]; loud: number[] }> {
  if (!asr) throw new Error('not loaded');
  const model = asr;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: options.echo, noiseSuppression: false, autoGainControl: false },
    video: false,
  });
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  const source = context.createMediaStreamSource(stream);
  const node = context.createScriptProcessor(FRAME, 1, 1);
  const cutter = new Cutter({ frameMs: FRAME_MS, ...options.cut });
  const heard: Heard[] = [];
  const loud: number[] = [];
  let queue: Promise<void> = Promise.resolve();
  let began = 0;
  recorded = [];
  node.onaudioprocess = (event) => {
    const frame = new Float32Array(event.inputBuffer.getChannelData(0));
    if (began === 0) began = Date.now();
    recorded.push(frame);
    loud.push(Math.round(loudness(frame)));
    const cut = cutter.take(frame);
    if (!cut) return;
    const closed = Date.now();
    const from = began + cut.start * FRAME_MS;
    const to = began + (cut.end + 1) * FRAME_MS;
    queue = queue.then(async () => {
      const text = await read(model, cut.audio, options.phrase);
      heard.push({ from, to, ready: Date.now(), text, stop: matchInterrupt(text, { phrase: options.phrase, english: true }) });
      void closed;
    });
  };
  source.connect(node);
  node.connect(context.destination);
  await context.resume();
  await new Promise((resolve) => setTimeout(resolve, options.seconds * 1000));
  node.onaudioprocess = null;
  node.disconnect();
  for (const track of stream.getTracks()) track.stop();
  await context.close();
  await queue;
  return { began, heard, loud };
}

/** What the microphone gave, as 16-bit samples in base64, for the driver to save. */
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

/** Reads a saved recording again, cut and read the same way, as fast as the model goes. */
async function scan(url: string, cut: Partial<CutOptions>, phrase: string | null): Promise<{ began: number; heard: Heard[]; loud: number[] }> {
  if (!asr) throw new Error('not loaded');
  const view = new DataView(await (await fetch(url)).arrayBuffer());
  const samples = new Float32Array((view.byteLength - 44) / 2);
  for (let i = 0; i < samples.length; i += 1) samples[i] = view.getInt16(44 + i * 2, true) / 32768;
  const cutter = new Cutter({ frameMs: FRAME_MS, ...cut });
  const heard: Heard[] = [];
  for (let at = 0; at + FRAME <= samples.length; at += FRAME) {
    const piece = cutter.take(samples.slice(at, at + FRAME));
    if (!piece) continue;
    const started = performance.now();
    const text = await read(asr, piece.audio, phrase);
    const to = (piece.end + 1) * FRAME_MS;
    heard.push({ from: piece.start * FRAME_MS, to, ready: to + (performance.now() - started), text, stop: matchInterrupt(text, { phrase, english: true }) });
  }
  return { began: 0, heard, loud: [] };
}

Object.assign(globalThis, { trial: { load, listen, scan, takeAudio } });
document.title = 'ready';
