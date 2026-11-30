import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { Cutter, type Cut, type CutOptions } from './cut';
import { readDictation } from './dictate-read';
import type { InterruptOptions } from './interrupt';
import { readInterrupt } from './interrupt-read';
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
 *
 * In interrupt mode (D-124) a reply is being read aloud meanwhile. The sound
 * is taken with echo cancelling on, so the app's own voice is not in it, and
 * cut short and quickly. Each stretch is read by the wake model, and anything
 * that does not begin with a stop word or the wake phrase is dropped here.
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
/**
 * Cutting in interrupt mode: a stop word is short and said alone, so the wait
 * for quiet is short too, and a stretch longer than a few seconds is not one.
 */
const INTERRUPT_CUT: Partial<CutOptions> = { quietMs: 400, minSpeechMs: 150, maxStretchMs: 3000 };

/**
 * Cutting while a fixed word said alone is waited for, such as "yes" or
 * "save" (D-133): a short word is kept. The wait for quiet stays long, since
 * dictation is sentences too.
 */
const SHORT_WORDS_CUT: Partial<CutOptions> = { minSpeechMs: 150 };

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

/** Dictation in English: as above, with a lone "save" read a second time (D-135). */
function dictationReader(asr: AutomaticSpeechRecognitionPipeline, language: string, words: string[]): Reader {
  return async (audio) => {
    const text = await readDictation(asr, audio, language, words);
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

/** Interrupt mode: only a stretch that begins with a stop word or the wake phrase leaves the page. */
function interruptReader(wake: AutomaticSpeechRecognitionPipeline, language: string, options: InterruptOptions): Reader {
  return async (audio) => {
    const text = await readInterrupt(wake, audio, language, options, WAKE_TOKENS);
    return text === null ? null : { text, woke: false };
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
  private readonly cutter: Cutter;
  private readonly warmth = new Warmth();
  private warm = false;
  private nowWarm: () => void = () => undefined;
  /** Settles once the microphone is really giving sound, or listening has been stopped. */
  readonly ready = new Promise<void>((resolve) => {
    this.nowWarm = resolve;
  });
  private queue: Promise<void> = Promise.resolve();
  private closed = false;

  private constructor(
    private readonly stream: MediaStream,
    private readonly context: AudioContext,
    private readonly node: ScriptProcessorNode,
    private readonly read: Reader,
    cut: Partial<CutOptions>,
    /**
     * Interrupt mode: nothing is handed back once this has been closed. By
     * then the host is listening another way, and a stop word finished late
     * would arrive there as if it were a request (D-124).
     */
    private readonly silentOnceClosed: boolean,
  ) {
    this.cutter = new Cutter({ frameMs: FRAME_MS, ...cut });
  }

  /** True while someone is speaking. */
  get speaking(): boolean {
    return this.cutter.speaking;
  }

  static async open(read: Reader, interrupting: boolean, shortWords: boolean): Promise<Capture> {
    // Raw sound, as the model was measured with (D-103): nothing is being
    // played while it listens, so there is no echo to cancel. In interrupt
    // mode a reply is being read, and echo cancelling takes the app's own
    // voice out of what is heard (measured, D-124).
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: interrupting, noiseSuppression: false, autoGainControl: false },
      video: false,
    });
    const context = new AudioContext({ sampleRate: SAMPLE_RATE });
    const source = context.createMediaStreamSource(stream);
    // A script processor rather than an audio worklet: a worklet would need a
    // second script file and a wider content policy, for no gain at this size.
    const node = context.createScriptProcessor(FRAME, 1, 1);
    const capture = new Capture(stream, context, node, read, interrupting ? INTERRUPT_CUT : shortWords ? SHORT_WORDS_CUT : {}, interrupting);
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
      // Saying when speech starts and stops lets the session wait while you talk.
      window.listening.state({ state: this.cutter.speaking ? 'hearing' : 'listening', problem: null });
    }
    if (cut) this.transcribe(cut);
  }

  /** Sends one stretch, with a little sound either side, to the model. */
  private transcribe(cut: Cut): void {
    this.queue = this.queue.then(async () => {
      try {
        const heard = await this.read(cut.audio);
        if (this.closed && this.silentOnceClosed) return;
        if (heard) window.listening.heard(heard.text.slice(0, MESSAGE_LIMIT));
      } catch {
        // One stretch the model could not read is skipped; listening goes on.
      }
    });
  }

  /** Stops the microphone at once, then finishes what was already heard. */
  async close(): Promise<void> {
    this.closed = true;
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

/** Counts starts and stops, so that a start overtaken while its model loaded opens nothing. */
let asked = 0;

async function start(
  mine: number,
  language: string,
  wake: { phrase: string } | null,
  interrupt: InterruptOptions | null,
  words: string[],
  shortWords: boolean,
  saveAgain: boolean,
): Promise<void> {
  if (capture) return;
  window.listening.state({ state: 'loading', problem: null });
  let read: Reader;
  try {
    // In wake mode only the small model is loaded at first; the speech model
    // loads for the first request and the sound waits for it.
    read = interrupt
      ? interruptReader(await loadWakeModel(), language, interrupt)
      : wake
        ? wakeReader(await loadWakeModel(), language, wake.phrase, words)
        : saveAgain
          ? dictationReader(await loadModel(), language, words)
          : speechReader(await loadModel(), language, words);
  } catch {
    if (mine === asked) window.listening.state({ state: 'off', problem: 'model' });
    return;
  }
  // Stopped while the model loaded: "off" has been said already.
  if (mine !== asked) return;
  let opened: Capture;
  try {
    opened = await Capture.open(read, interrupt !== null, shortWords);
  } catch {
    if (mine === asked) window.listening.state({ state: 'off', problem: 'microphone' });
    return;
  }
  if (mine !== asked) {
    await opened.close();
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

/** Interrupt mode as asked for, taken only in its exact shape. */
function interruptOf(asked: unknown): InterruptOptions | null {
  if (typeof asked !== 'object' || asked === null) return null;
  const { phrase, english } = asked as { phrase?: unknown; english?: unknown };
  if (typeof english !== 'boolean' || (phrase !== null && typeof phrase !== 'string')) return null;
  return { phrase, english };
}

let stopping: Promise<void> | null = null;
async function stop(): Promise<void> {
  asked += 1;
  const current = capture;
  capture = null;
  if (current) {
    stopping = current.close();
    await stopping;
    stopping = null;
  } else if (stopping) {
    // A second stop while the first is still reading what it had heard:
    // "off" is said only after that has been handed back, never before it.
    await stopping;
  }
  window.listening.state({ state: 'off', problem: null });
}

window.listening.onCommand((command) => {
  if (command.kind === 'start') {
    const mine = (asked += 1);
    void (stopping ?? Promise.resolve()).then(() => start(mine, command.language, command.wake, interruptOf(command.interrupt), wordsOf(command.words), command.shortWords === true, command.saveAgain === true));
  } else {
    void stop();
  }
});
