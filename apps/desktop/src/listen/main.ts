import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { Cutter, type Cut } from './cut';
import { readSpeech } from './read';
import { Warmth } from './warm';
import { matchWake, restAfter } from './wake';

/**
 * The listening window's page. It never shows anything. On "start" it opens
 * the microphone, cuts what it hears into stretches of speech, turns each into
 * text with the speech model on this Mac's graphics chip, and hands back the
 * text. Sound never leaves this page (D-102).
 *
 * In wake mode (D-111) each stretch is first read by the small wake model.
 * Anything that does not begin with the wake phrase is dropped here and never
 * leaves the page. When it does, the same sound is read again by the speech
 * model and only what followed the phrase is handed back.
 */

// The model and the runtime come only from the app's own files. Without these
// the library would fetch both from the internet and keep copies in the browser.
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = '/';
env.useBrowserCache = false;
env.useWasmCache = false;
const onnx = env.backends.onnx as { wasm?: { wasmPaths?: string } };
if (onnx.wasm) onnx.wasm.wasmPaths = '/ort/';

const MODEL = 'speech-model';
const WAKE_MODEL = 'wake-model';
/** Only the first words of a stretch matter for waking, and a small model can repeat one word for seconds. */
const WAKE_TOKENS = 24;
const SAMPLE_RATE = 16_000;
const FRAME = 512;
const FRAME_MS = (FRAME / SAMPLE_RATE) * 1000;
const MESSAGE_LIMIT = 8000;

let model: Promise<AutomaticSpeechRecognitionPipeline> | null = null;
let wakeModel: Promise<AutomaticSpeechRecognitionPipeline> | null = null;
let capture: Capture | null = null;

const loadWakeModel = (): Promise<AutomaticSpeechRecognitionPipeline> => {
  wakeModel ??= pipeline('automatic-speech-recognition', WAKE_MODEL, {
    device: 'webgpu',
    dtype: { encoder_model: 'q4f16', decoder_model_merged: 'q4f16' },
  }).catch((error: unknown) => {
    wakeModel = null;
    throw error;
  });
  return wakeModel;
};

/** Turns one stretch of sound into what is handed back, or null for nothing. */
type Reader = (audio: Float32Array) => Promise<{ text: string; woke: boolean } | null>;

/** Today's listening: every stretch, read by the speech model. */
function speechReader(asr: AutomaticSpeechRecognitionPipeline, language: string, words: string[]): Reader {
  return async (audio) => {
    const text = await readSpeech(asr, audio, { language, words });
    return text === '' ? null : { text, woke: false };
  };
}

/** Wake mode: only what follows the wake phrase ever leaves the page. */
function wakeReader(wake: AutomaticSpeechRecognitionPipeline, language: string, phrase: string, words: string[]): Reader {
  return async (audio) => {
    // The wake model is shown no words: what may leave this page is decided by the phrase alone.
    const first = await readSpeech(wake, audio, { language, maxNewTokens: WAKE_TOKENS });
    const matched = matchWake(first, phrase);
    if (!matched) return null;
    if (matched.rest === '') return { text: '', woke: true };
    // The request is read again by the better model; the phrase is taken off
    // what it heard, or as many words as the wake model said it took.
    const full = await readSpeech(await loadModel(), audio, { language, words });
    const again = matchWake(full, phrase);
    const rest = again ? again.rest : restAfter(full.split(/\s+/).filter(Boolean), matched.pieces);
    return { text: rest, woke: true };
  };
}

const loadModel = (): Promise<AutomaticSpeechRecognitionPipeline> => {
  model ??= pipeline('automatic-speech-recognition', MODEL, {
    device: 'webgpu',
    dtype: { encoder_model: 'q4f16', decoder_model_merged: 'q4f16' },
  }).catch((error: unknown) => {
    model = null;
    throw error;
  });
  return model;
};

class Capture {
  private readonly cutter = new Cutter({ frameMs: FRAME_MS });
  private readonly warmth = new Warmth();
  private warm = false;
  private nowWarm: () => void = () => undefined;
  /** Settles once the microphone is really giving sound, or listening has been stopped. */
  readonly ready = new Promise<void>((resolve) => {
    this.nowWarm = resolve;
  });
  private queue: Promise<void> = Promise.resolve();

  private constructor(
    private readonly stream: MediaStream,
    private readonly context: AudioContext,
    private readonly node: ScriptProcessorNode,
    private readonly read: Reader,
  ) {}

  /** True while someone is speaking. */
  get speaking(): boolean {
    return this.cutter.speaking;
  }

  static async open(read: Reader): Promise<Capture> {
    // Raw sound, as the model was measured with (D-103). Nothing is being
    // played while it listens, so there is no echo to cancel.
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      video: false,
    });
    const context = new AudioContext({ sampleRate: SAMPLE_RATE });
    const source = context.createMediaStreamSource(stream);
    // A script processor rather than an audio worklet: a worklet would need a
    // second script file and a wider content policy, for no gain at this size.
    const node = context.createScriptProcessor(FRAME, 1, 1);
    const capture = new Capture(stream, context, node, read);
    node.onaudioprocess = (event) => capture.take(new Float32Array(event.inputBuffer.getChannelData(0)));
    source.connect(node);
    node.connect(context.destination);
    // A hidden window's audio can start suspended; it must run to hear anything.
    await context.resume();
    if (context.state !== 'running') {
      await capture.close();
      throw new Error('The sound could not be started.');
    }
    return capture;
  }

  private take(samples: Float32Array): void {
    const before = this.cutter.speaking;
    const cut = this.cutter.take(samples);
    if (!this.warm) {
      // What is said meanwhile is still read; only "listening" waits (warm.ts).
      this.warm = this.warmth.push(samples, performance.now());
      if (this.warm) this.nowWarm();
    } else if (this.cutter.speaking !== before) {
      // Saying when speech starts and stops lets hands-free wait while you talk.
      window.listening.state({ state: this.cutter.speaking ? 'hearing' : 'listening', problem: null });
    }
    if (cut) this.transcribe(cut);
  }

  /** Sends one stretch, with a little sound either side, to the model. */
  private transcribe(cut: Cut): void {
    this.queue = this.queue.then(async () => {
      try {
        const heard = await this.read(cut.audio);
        if (heard) window.listening.heard(heard.text.slice(0, MESSAGE_LIMIT));
      } catch {
        // One stretch the model could not read is skipped; listening goes on.
      }
    });
  }

  /** Stops the microphone at once, then finishes what was already heard. */
  async close(): Promise<void> {
    this.nowWarm();
    this.node.onaudioprocess = null;
    this.node.disconnect();
    for (const track of this.stream.getTracks()) track.stop();
    const cut = this.cutter.flush();
    if (cut) this.transcribe(cut);
    await this.context.close().catch(() => undefined);
    await this.queue;
  }
}

async function start(language: string, wake: { phrase: string } | null, words: string[]): Promise<void> {
  if (capture) return;
  window.listening.state({ state: 'loading', problem: null });
  let read: Reader;
  try {
    // In wake mode only the small model is loaded at first; the speech model
    // loads for the first request and the sound waits for it.
    read = wake
      ? wakeReader(await loadWakeModel(), language, wake.phrase, words)
      : speechReader(await loadModel(), language, words);
  } catch {
    window.listening.state({ state: 'off', problem: 'model' });
    return;
  }
  let opened: Capture;
  try {
    opened = await Capture.open(read);
  } catch {
    window.listening.state({ state: 'off', problem: 'microphone' });
    return;
  }
  capture = opened;
  // A headset gives nothing while it wakes, so "listening" is said only once
  // sound is arriving. Stopped meanwhile, nothing more is said here.
  await opened.ready;
  if (capture !== opened) return;
  window.listening.state({ state: opened.speaking ? 'hearing' : 'listening', problem: null });
}

/** The words the model is told to expect (D-115), taken only as a short list of short strings. */
const WORDS_LIMIT = 60;
const WORD_LENGTH = 40;
const wordsOf = (words: unknown): string[] =>
  Array.isArray(words)
    ? words.filter((word): word is string => typeof word === 'string' && word.length <= WORD_LENGTH).slice(-WORDS_LIMIT)
    : [];

let stopping: Promise<void> | null = null;
async function stop(): Promise<void> {
  const current = capture;
  capture = null;
  if (current) {
    stopping = current.close();
    await stopping;
    stopping = null;
  }
  window.listening.state({ state: 'off', problem: null });
}

window.listening.onCommand((command) => {
  if (command.kind === 'start') {
    void (stopping ?? Promise.resolve()).then(() => start(command.language, command.wake, wordsOf(command.words)));
  } else {
    void stop();
  }
});
