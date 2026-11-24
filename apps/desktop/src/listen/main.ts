import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { Endpointer, loudness, type Stretch } from './endpoint';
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
/** A little sound either side of a stretch, so first and last syllables are kept. */
const MARGIN_FRAMES = 6;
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

const textOf = (output: unknown): string => {
  const result = output as { text: string } | Array<{ text: string }>;
  return (Array.isArray(result) ? result.map((part) => part.text).join(' ') : result.text).trim();
};

/** Turns one stretch of sound into what is handed back, or null for nothing. */
type Reader = (audio: Float32Array) => Promise<{ text: string; woke: boolean } | null>;

/** Today's listening: every stretch, read by the speech model. */
function speechReader(asr: AutomaticSpeechRecognitionPipeline, language: string): Reader {
  return async (audio) => {
    const text = textOf(await asr(audio, { language, task: 'transcribe' }));
    return text === '' ? null : { text, woke: false };
  };
}

/** Wake mode: only what follows the wake phrase ever leaves the page. */
function wakeReader(wake: AutomaticSpeechRecognitionPipeline, language: string, phrase: string): Reader {
  return async (audio) => {
    const first = textOf(await wake(audio, { language, task: 'transcribe', max_new_tokens: WAKE_TOKENS }));
    const matched = matchWake(first, phrase);
    if (!matched) return null;
    if (matched.rest === '') return { text: '', woke: true };
    // The request is read again by the better model; the phrase is taken off
    // what it heard, or as many words as the wake model said it took.
    const full = textOf(await (await loadModel())(audio, { language, task: 'transcribe' }));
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
  /** Recent frames; `first` is the endpointer's number for frames[0]. */
  private frames: Float32Array[] = [];
  private first = 0;
  private readonly endpointer = new Endpointer({ frameMs: FRAME_MS });
  private queue: Promise<void> = Promise.resolve();

  private constructor(
    private readonly stream: MediaStream,
    private readonly context: AudioContext,
    private readonly node: ScriptProcessorNode,
    private readonly read: Reader,
  ) {}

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
    this.frames.push(samples);
    const before = this.endpointer.speaking;
    const stretch = this.endpointer.push(loudness(samples));
    // Saying when speech starts and stops lets hands-free wait while you talk.
    if (this.endpointer.speaking !== before) {
      window.listening.state({ state: this.endpointer.speaking ? 'hearing' : 'listening', problem: null });
    }
    if (stretch) {
      this.transcribe(stretch);
    } else if (!this.endpointer.speaking && this.frames.length > MARGIN_FRAMES) {
      // Between stretches only the margin before the next one is kept.
      const drop = this.frames.length - MARGIN_FRAMES;
      this.frames.splice(0, drop);
      this.first += drop;
    }
  }

  /** Sends one stretch, with a little sound either side, to the model. */
  private transcribe(stretch: Stretch): void {
    const from = Math.max(this.first, stretch.start - MARGIN_FRAMES);
    const to = Math.min(this.first + this.frames.length - 1, stretch.end + MARGIN_FRAMES);
    const pieces = this.frames.slice(from - this.first, to - this.first + 1);
    this.frames.splice(0, to - this.first + 1);
    this.first = to + 1;
    if (pieces.length === 0) return;
    const audio = new Float32Array(pieces.length * FRAME);
    pieces.forEach((piece, index) => audio.set(piece, index * FRAME));
    this.queue = this.queue.then(async () => {
      try {
        const heard = await this.read(audio);
        if (heard) window.listening.heard(heard.text.slice(0, MESSAGE_LIMIT));
      } catch {
        // One stretch the model could not read is skipped; listening goes on.
      }
    });
  }

  /** Stops the microphone at once, then finishes what was already heard. */
  async close(): Promise<void> {
    this.node.onaudioprocess = null;
    this.node.disconnect();
    for (const track of this.stream.getTracks()) track.stop();
    const stretch = this.endpointer.flush();
    if (stretch) this.transcribe(stretch);
    await this.context.close().catch(() => undefined);
    await this.queue;
  }
}

async function start(language: string, wake: { phrase: string } | null): Promise<void> {
  if (capture) return;
  window.listening.state({ state: 'loading', problem: null });
  let read: Reader;
  try {
    // In wake mode only the small model is loaded at first; the speech model
    // loads for the first request and the sound waits for it.
    read = wake
      ? wakeReader(await loadWakeModel(), language, wake.phrase)
      : speechReader(await loadModel(), language);
  } catch {
    window.listening.state({ state: 'off', problem: 'model' });
    return;
  }
  try {
    capture = await Capture.open(read);
  } catch {
    window.listening.state({ state: 'off', problem: 'microphone' });
    return;
  }
  window.listening.state({ state: 'listening', problem: null });
}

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
    void (stopping ?? Promise.resolve()).then(() => start(command.language, command.wake));
  } else {
    void stop();
  }
});
