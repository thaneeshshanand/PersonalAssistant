import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { Cutter, type CutOptions } from '../../../src/listen/cut';
import { readDictation } from '../../../src/listen/dictate-read';
import { readSpeech } from '../../../src/listen/read';
import { Warmth } from '../../../src/listen/warm';

/**
 * Throwaway page for measuring listening (D-103). It cuts a recording into
 * stretches with the app's own cutter, reads each with the speech model as
 * the listening page does, and hands back the words. It also records the
 * microphone, held open for the whole run, to make the set. Driven from run.ts
 * through Playwright; nothing here is product code.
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

let asr: AutomaticSpeechRecognitionPipeline | null = null;

async function load(): Promise<number> {
  const started = performance.now();
  asr = await pipeline('automatic-speech-recognition', 'speech-model', {
    device: 'webgpu',
    dtype: { encoder_model: 'q4f16', decoder_model_merged: 'q4f16' },
  });
  // One short warm-up, so the first stretch measured is not also the first run.
  await asr(new Float32Array(SAMPLE_RATE), { language: 'en', task: 'transcribe' });
  return Math.round(performance.now() - started);
}

export interface ReadOptions {
  language?: string;
  /** How the sound is cut; anything left out is as the app has it. */
  cut?: Omit<CutOptions, 'frameMs'>;
  /** Words the model is told to expect. */
  words?: string[];
  /** Show the model the stretch before, as the app would within one sentence. */
  earlier?: boolean;
  /** Read as while dictating into a note: a lone "save" is read a second time (D-135). */
  dictating?: boolean;
}

export interface Stretch {
  /** Seconds into the recording. */
  at: number;
  seconds: number;
  text: string;
  ms: number;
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

/** Reads one recording as the listening page would have heard it. */
async function read(url: string, options: ReadOptions = {}): Promise<Stretch[]> {
  if (!asr) throw new Error('the model is not loaded');
  const samples = samplesOf(await (await fetch(url)).arrayBuffer());
  const cutter = new Cutter({ frameMs: FRAME_MS, ...options.cut });
  const cuts = [];
  for (let at = 0; at + FRAME <= samples.length; at += FRAME) {
    const cut = cutter.take(samples.subarray(at, at + FRAME).slice());
    if (cut) cuts.push(cut);
  }
  const last = cutter.flush();
  if (last) cuts.push(last);
  const out: Stretch[] = [];
  for (const cut of cuts) {
    const started = performance.now();
    const text = options.dictating
      ? await readDictation(asr, cut.audio, options.language ?? 'en', options.words ?? [])
      : await readSpeech(asr, cut.audio, {
          language: options.language ?? 'en',
          words: options.words,
          earlier: options.earlier ? out.at(-1)?.text : undefined,
        });
    out.push({ at: (cut.start * FRAME) / SAMPLE_RATE, seconds: cut.audio.length / SAMPLE_RATE, text, ms: Math.round(performance.now() - started) });
  }
  return out;
}

interface Recording {
  stream: MediaStream;
  context: AudioContext;
  node: ScriptProcessorNode;
  /** The sentence being recorded, or null between sentences. */
  frames: Float32Array[] | null;
}
let recording: Recording | null = null;

/**
 * Opens the microphone as the listening page does, unless told otherwise, and
 * holds it open for the whole run. A headset gives nothing while it wakes
 * (src/listen/warm.ts), and opening it for every sentence lost the first
 * words of most; so this answers only once sound is arriving.
 */
async function open(sound: { autoGainControl?: boolean; noiseSuppression?: boolean } = {}): Promise<string> {
  if (recording) throw new Error('already open');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: false,
      noiseSuppression: sound.noiseSuppression ?? false,
      autoGainControl: sound.autoGainControl ?? false,
    },
    video: false,
  });
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  const source = context.createMediaStreamSource(stream);
  const node = context.createScriptProcessor(FRAME, 1, 1);
  const current: Recording = { stream, context, node, frames: null };
  const warmth = new Warmth();
  const warm = new Promise<void>((resolve) => {
    node.onaudioprocess = (event) => {
      const frame = new Float32Array(event.inputBuffer.getChannelData(0));
      if (warmth.push(frame, performance.now())) resolve();
      current.frames?.push(frame);
    };
  });
  source.connect(node);
  node.connect(context.destination);
  await context.resume();
  recording = current;
  await warm;
  return stream.getAudioTracks()[0]?.label ?? '';
}

/** Starts keeping what the open microphone hears. */
function begin(): void {
  if (!recording) throw new Error('the microphone is not open');
  recording.frames = [];
}

/** Stops keeping it and hands back the sentence, as 16-bit samples in base64. */
function end(): string {
  const frames = recording?.frames ?? [];
  if (recording) recording.frames = null;
  const bytes = new Uint8Array(frames.length * FRAME * 2);
  const view = new DataView(bytes.buffer);
  frames.forEach((frame, f) =>
    frame.forEach((sample, i) => view.setInt16((f * FRAME + i) * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true)),
  );
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/** Lets go of the microphone. */
async function close(): Promise<void> {
  const current = recording;
  recording = null;
  if (!current) return;
  current.node.onaudioprocess = null;
  current.node.disconnect();
  for (const track of current.stream.getTracks()) track.stop();
  await current.context.close();
}

const trial = { load, read, open, begin, end, close };
export type Trial = typeof trial;
Object.assign(globalThis, { trial });
document.title = 'ready';
