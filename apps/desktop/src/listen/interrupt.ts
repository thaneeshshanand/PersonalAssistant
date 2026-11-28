import { matchWake, nearly } from './wake';

/**
 * Whether what was heard while a reply is being read asks it to stop (D-124).
 * Used by the listening page in interrupt mode, to drop everything else
 * inside the page, and again by the main process, which is what decides.
 *
 * The words are a fixed list. What was heard must begin with one of them, or
 * with the wake phrase. Whatever follows is thrown away by both: nothing
 * heard while the app speaks is ever a request, so the worst the app's own
 * voice can do, leaking into the microphone, is make it stop talking.
 */

/** Left out on purpose: "okay", "yes" and "you", which the model writes for noise, and every confirmation word that means yes. */
export const STOP_WORDS: readonly string[] = [
  'stop',
  'wait',
  'no',
  'hold on',
  'hang on',
  'pause',
  'quiet',
  'enough',
  'thats enough',
  'never mind',
  'nevermind',
  'cancel',
  'one moment',
  'one second',
  'excuse me',
];

/** One of these may come first: "okay, stop". */
const FILLERS = new Set(['oh', 'um', 'uh', 'so', 'okay', 'ok', 'and', 'hey']);

const STOPS = STOP_WORDS.map((words) => words.split(' '));

/** Lower case, letters only, apostrophes dropped: "That's enough!" is "thats enough". */
function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter(Boolean);
}

export interface InterruptOptions {
  /** The wake phrase, which always interrupts; null when there is none. */
  phrase: string | null;
  /** The stop words are English. In another language only the wake phrase interrupts. */
  english: boolean;
}

/**
 * Echo cancelling clips the start of whatever is said over a reply (measured,
 * D-124), so the phrase's first word is often lost: "Hey Assistant" arrives as
 * "Dear assistant" or "We are Assistant". Two or three words that end with
 * the phrase's last word therefore count here, where all they can do is stop.
 */
const CLIPPED_PHRASE_WORDS = 3;
const CLIPPED_NAME_LETTERS = 4;

function clippedPhrase(heard: string[], phrase: string): boolean {
  const target = wordsOf(phrase);
  const name = target[target.length - 1];
  if (target.length < 2 || name === undefined || name.length < CLIPPED_NAME_LETTERS) return false;
  if (heard.length < 2 || heard.length > CLIPPED_PHRASE_WORDS) return false;
  return nearly(heard[heard.length - 1]!, name);
}

/**
 * The words the wake model is told to expect while it listens for a stop: the
 * list itself and the phrase, nothing of the user's. Measured (D-124), a
 * clipped "stop" is otherwise written as "strong" or "John" half the time.
 */
export function interruptHint(options: InterruptOptions): string[] {
  const words = options.english ? STOP_HINT : [];
  return options.phrase === null ? [...words] : [...words, options.phrase];
}

/** The list as someone would write it; "That's enough" is spelled properly for the model. */
const STOP_HINT = STOP_WORDS.filter((word) => word !== 'nevermind').map((word) => {
  const written = word === 'thats enough' ? "that's enough" : word;
  return written.charAt(0).toUpperCase() + written.slice(1);
});

/**
 * The hint is only used on a stretch this short. Shown the words, the model
 * will also write them for sound that is not speech, and for other talk; a
 * stop word said alone is short, and those mostly are not (measured, D-124).
 */
export const HINT_MAX_MS = 1400;

/** True when the text begins with a stop word or the wake phrase. */
export function matchInterrupt(text: string, options: InterruptOptions): boolean {
  if (options.phrase !== null && matchWake(text, options.phrase)) return true;
  const heard = wordsOf(text);
  if (options.phrase !== null && clippedPhrase(heard, options.phrase)) return true;
  if (!options.english) return false;
  const from = heard.length > 1 && FILLERS.has(heard[0]!) ? 1 : 0;
  return STOPS.some((stop) => stop.every((word, index) => heard[from + index] === word));
}
