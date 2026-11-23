import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { Endpointer, loudness, type Stretch } from './endpoint';

/**
 * The listening window's page. It never shows anything. On "start" it opens
 * the microphone, cuts what it hears into stretches of speech, turns each into
 * text with the speech model on this Mac's graphics chip, and hands back the
 * text. Sound never leaves this page (D-102).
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
const SAMPLE_RATE = 16_000;
const FRAME = 512;
const FRAME_MS = (FRAME / SAMPLE_RATE) * 1000;
/** A little sound either side of a stretch, so first and last syllables are kept. */
const MARGIN_FRAMES = 6;
const MESSAGE_LIMIT = 8000;

let model: Promise<AutomaticSpeechRecognitionPipeline> | null = null;
let capture: Capture | null = null;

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
    private readonly asr: AutomaticSpeechRecognitionPipeline,
    private readonly language: string,
  ) {}

  static async open(asr: AutomaticSpeechRecognitionPipeline, language: string): Promise<Capture> {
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
    const capture = new Capture(stream, context, node, asr, language);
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
        const output = await this.asr(audio, { language: this.language, task: 'transcribe' });
        const text = (Array.isArray(output) ? output.map((part) => part.text).join(' ') : output.text).trim();
        if (text !== '') window.listening.heard(text.slice(0, MESSAGE_LIMIT));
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

async function start(language: string): Promise<void> {
  if (capture) return;
  window.listening.state({ state: 'loading', problem: null });
  let asr: AutomaticSpeechRecognitionPipeline;
  try {
    asr = await loadModel();
  } catch {
    window.listening.state({ state: 'off', problem: 'model' });
    return;
  }
  try {
    capture = await Capture.open(asr, language);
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
    void (stopping ?? Promise.resolve()).then(() => start(command.language));
  } else {
    void stop();
  }
});
