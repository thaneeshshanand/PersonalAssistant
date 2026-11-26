import { matchWake } from './wake';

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
  /** The wake phrase, which always interrupts; null when there is none (hands-free). */
  phrase: string | null;
  /** The stop words are English. In another language only the wake phrase interrupts. */
  english: boolean;
}

/** True when the text begins with a stop word or the wake phrase. */
export function matchInterrupt(text: string, options: InterruptOptions): boolean {
  if (options.phrase !== null && matchWake(text, options.phrase)) return true;
  if (!options.english) return false;
  const heard = wordsOf(text);
  const from = heard.length > 1 && FILLERS.has(heard[0]!) ? 1 : 0;
  return STOPS.some((stop) => stop.every((word, index) => heard[from + index] === word));
}
