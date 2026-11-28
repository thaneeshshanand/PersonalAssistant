import { AutoTokenizer, env, StyleTextToSpeech2Model, Tensor, type PreTrainedTokenizer } from '@huggingface/transformers';
import { phonemes, pieces, type Accent } from './phonemes';
import { SentenceQueue } from './queue';

/**
 * The speaking window's page. It never shows anything. On "say" it turns each
 * sentence into phonemes, runs the voice model on this Mac's graphics chip and
 * plays the sound, making the next sentence while one plays. It hands back
 * only whether it has finished, never text or sound (D-107).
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

const MODEL = 'voice-model';
const SAMPLE_RATE = 24_000;
const STYLE_SIZE = 256;
/** A voice file holds one style row for each input length up to this. */
const STYLE_ROWS = 510;
/** The voices' file names; the main process has already checked the name against the shipped ones. */
const VOICE_NAME = /^[ab][fm]_[a-z]+$/;

interface Voice {
  model: StyleTextToSpeech2Model;
  tokenizer: PreTrainedTokenizer;
}
interface Piece {
  text: string;
  voice: string;
  rate: number;
  /** The last piece of its sentence: once it has played, the sentence is done. */
  last: boolean;
}

let loading: Promise<Voice> | null = null;
const styles = new Map<string, Promise<Float32Array>>();
/** The number of the latest command, echoed back so the host can tell old news from new. */
let seq = 0;
let context: AudioContext | null = null;
let playing: AudioBufferSourceNode | null = null;
/** The model runs one sentence at a time. */
let making: Promise<unknown> = Promise.resolve();

const load = (): Promise<Voice> => {
  loading ??= Promise.all([
    // Full precision: on the graphics chip the half-precision file makes only silence (D-108).
    StyleTextToSpeech2Model.from_pretrained(MODEL, { device: 'webgpu', dtype: 'fp32' }),
    AutoTokenizer.from_pretrained(MODEL),
  ])
    .then(([model, tokenizer]) => ({ model, tokenizer }))
    .catch((error: unknown) => {
      loading = null;
      throw error;
    });
  return loading;
};

const style = (voice: string): Promise<Float32Array> => {
  let found = styles.get(voice);
  if (!found) {
    found = fetch(`/voice-model/voices/${voice}.bin`)
      .then((response) => {
        if (!response.ok) throw new Error('No such voice');
        return response.arrayBuffer();
      })
      .then((bytes) => new Float32Array(bytes));
    found.catch(() => styles.delete(voice));
    styles.set(voice, found);
  }
  return found;
};

type Sound = Float32Array<ArrayBuffer>;

async function make(piece: Piece): Promise<Sound | null> {
  const run = making.then(async () => {
    const { model, tokenizer } = await load();
    const accent: Accent = piece.voice.startsWith('b') ? 'british' : 'american';
    const spoken = await phonemes(piece.text, accent);
    if (spoken === '') return null;
    const { input_ids } = tokenizer(spoken, { truncation: true });
    const rows = await style(piece.voice);
    // The voice's style is chosen by the length of what is read.
    const row = Math.min(Math.max(input_ids.dims.at(-1)! - 2, 0), STYLE_ROWS - 1);
    const { waveform } = await model({
      input_ids,
      style: new Tensor('float32', rows.slice(row * STYLE_SIZE, (row + 1) * STYLE_SIZE), [1, STYLE_SIZE]),
      speed: new Tensor('float32', [piece.rate], [1]),
    });
    return new Float32Array(waveform.data as Float32Array);
  });
  making = run.catch(() => undefined);
  return run;
}

async function play(samples: Sound): Promise<void> {
  context ??= new AudioContext({ sampleRate: SAMPLE_RATE });
  // A hidden window's audio can start suspended.
  if (context.state !== 'running') await context.resume();
  const buffer = context.createBuffer(1, samples.length, SAMPLE_RATE);
  buffer.copyToChannel(samples, 0);
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  playing = source;
  await new Promise<void>((resolve) => {
    source.onended = () => resolve();
    source.start();
  });
  if (playing === source) playing = null;
}

/**
 * How many of the sentences it was given have been read to their end since it
 * was last stopped (D-125). A count and nothing else, so that a reply stopped
 * by voice can be read on from the sentence it was in.
 */
let done = 0;

const queue = new SentenceQueue<Piece, Sound>(
  make,
  play,
  () => window.speaking.state({ seq, speaking: false, problem: null, done }),
  (piece) => {
    if (!piece.last) return;
    done += 1;
    window.speaking.state({ seq, speaking: true, problem: null, done });
  },
);

async function say(command: { seq: number; sentences: string[]; voice: string; rate: number }): Promise<void> {
  seq = command.seq;
  if (!VOICE_NAME.test(command.voice)) return;
  try {
    await load();
  } catch {
    queue.stop();
    window.speaking.state({ seq, speaking: false, problem: 'model', done });
    return;
  }
  // Stopped or replaced while the model loaded.
  if (seq !== command.seq) return;
  const items = command.sentences.flatMap((sentence) => {
    const parts = pieces(sentence);
    // A sentence nothing can be made of still counts as one given and done with.
    const texts = parts.length > 0 ? parts : [''];
    return texts.map((text, index) => ({ text, voice: command.voice, rate: command.rate, last: index === texts.length - 1 }));
  });
  queue.add(items);
}

function stop(next: number): void {
  seq = next;
  queue.stop();
  // Cut at once, mid-word if need be.
  const source = playing;
  playing = null;
  source?.stop();
  done = 0;
  window.speaking.state({ seq, speaking: false, problem: null, done });
}

window.speaking.onCommand((command) => {
  if (command.kind === 'say') void say(command);
  else stop(command.seq);
});
