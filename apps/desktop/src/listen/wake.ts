/**
 * Whether what the wake model heard begins with the wake phrase, and what
 * was said after it (D-111). Used by the listening page in wake mode, and by
 * the main process for the listening stand-in in tests, so both decide alike.
 *
 * Measured in features/always-listening.md, step 1: each word may differ from
 * the phrase's by a quarter of its letters, so a short word like "hey" must be
 * heard exactly while "assistant" may lose two letters. A filler may come
 * first ("oh, hey assistant"). Whisper writes the owner's "hey" as "he is" or
 * "here" about one time in ten, so those count too when the phrase starts
 * with "hey". Nothing else is loosened.
 */

const FILLERS = new Set(['oh', 'um', 'uh', 'so', 'okay', 'ok', 'and']);
/** How Whisper writes a spoken "hey" (step 1). */
const HEY_AS = ['hey', 'hay', 'he', 'he is', 'here', 'here is', 'here you'];
const TOLERANCE = 0.25;

/** Lower case, letters only, apostrophes dropped: "Assistant's," is "assistants". */
function wordsOf(token: string): string[] {
  return token
    .toLowerCase()
    .replace(/'/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter(Boolean);
}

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

/** Whether a heard word is the wanted one, allowing a quarter of its letters to differ. */
export const nearly = (heard: string, wanted: string): boolean => distance(heard, wanted) <= Math.floor(wanted.length * TOLERANCE);

/** The phrase as words, and the other ways it may be heard. */
export function spellingsOf(phrase: string): string[][] {
  const words = wordsOf(phrase);
  if (words[0] !== 'hey') return [words];
  return HEY_AS.map((hey) => [...hey.split(' '), ...words.slice(1)]);
}

export interface WakeMatch {
  /** What was said after the phrase, as heard, or '' when only the phrase was said. */
  rest: string;
  /** How many of the text's own space-separated pieces the phrase took up. */
  pieces: number;
}

/** The phrase at the start of the text, allowing small mis-hearings, or null. */
export function matchWake(text: string, phrase: string): WakeMatch | null {
  const pieces = text.trim().split(/\s+/).filter(Boolean);
  const heard: Array<{ word: string; piece: number }> = [];
  pieces.forEach((piece, index) => {
    for (const word of wordsOf(piece)) heard.push({ word, piece: index });
  });
  for (const target of spellingsOf(phrase)) {
    if (target.length === 0) continue;
    const from = heard.length > 0 && FILLERS.has(heard[0]!.word) && !FILLERS.has(target[0]!) ? 1 : 0;
    if (heard.length < from + target.length) continue;
    const matches = target.every((word, index) => nearly(heard[from + index]!.word, word));
    if (!matches) continue;
    const last = heard[from + target.length - 1]!.piece;
    return { rest: restAfter(pieces, last + 1), pieces: last + 1 };
  }
  return null;
}

/** The text from the given piece on, without the comma or stop left after the phrase. */
export function restAfter(pieces: string[], from: number): string {
  return pieces
    .slice(from)
    .join(' ')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .trim();
}
