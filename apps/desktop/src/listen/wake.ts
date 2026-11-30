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
 *
 * A word of the phrase may also arrive in pieces ("Al Fred" for "Alfred"):
 * up to three words heard, run together, count when they spell it exactly.
 * No letter may differ then: with the allowance as well, "Hey, assist a
 * friend" would wake "Hey Assistant" (D-136).
 *
 * A name may also be written as other words that sound the same: the owner's
 * "Hey, Alfred" came back as "Hey, I'll fret" in 7 of 62 tries. Those count
 * only when the phrase is the whole stretch, so talk that goes on without a
 * pause ("Hey, I'll fry it up for you") never wakes by its sound (D-136).
 */

const FILLERS = new Set(['oh', 'um', 'uh', 'so', 'okay', 'ok', 'and']);
/** How Whisper writes a spoken "hey" (step 1). */
const HEY_AS = ['hey', 'hay', 'he', 'he is', 'here', 'here is', 'here you'];
const TOLERANCE = 0.25;
/** Most words heard that may be run together to make one word of the phrase. */
const MOST_PIECES = 3;
/**
 * A word of the phrase is taken by its sound only if it has this many letters
 * and its sound holds this many besides the folded vowel: "Alfred" has six,
 * and four. With fewer, too much sounds the same: "hey" is not "hi", "Al" is
 * not "I'll", and "Eddie" is not "idea".
 */
const SOUND_LETTERS = 5;
const SOUND_CONSONANTS = 4;

/**
 * How a word sounds, roughly, to compare a name with what was written for it:
 * every vowel is the same vowel, d is t, and a doubled letter is one. So
 * "illfret" and "alfred" are alike. Nothing else is folded: each folding lets
 * more words in, and only these were seen on the owner's voice (D-136).
 */
export function soundOf(word: string): string {
  return word
    .replace(/[aeiouy]+/g, 'a')
    .replace(/d/g, 't')
    .replace(/(.)\1+/g, '$1');
}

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
  // As spelled first; only if that fails, by sound, and then only the phrase alone.
  for (const alone of [false, true]) {
    for (const target of spellingsOf(phrase)) {
      if (target.length === 0) continue;
      const from = heard.length > 0 && FILLERS.has(heard[0]!.word) && !FILLERS.has(target[0]!) ? 1 : 0;
      const end = phraseEnd(heard, from, target, 0, alone);
      if (end === null) continue;
      const last = heard[end - 1]!.piece;
      return { rest: restAfter(pieces, last + 1), pieces: last + 1 };
    }
  }
  return null;
}

/**
 * Where the phrase ends among the words heard, or null. Each word of the
 * phrase is first looked for as one word heard, then as two or three run
 * together. With `alone`, a word with enough consonants may also be taken by
 * its sound, and the phrase must then be everything that was heard.
 */
function phraseEnd(heard: ReadonlyArray<{ word: string }>, at: number, target: readonly string[], index: number, alone: boolean): number | null {
  if (index === target.length) return alone && at !== heard.length ? null : at;
  const wanted = target[index]!;
  const sound = alone && wanted.length >= SOUND_LETTERS ? soundOf(wanted) : '';
  const bySound = sound.replace(/a/g, '').length >= SOUND_CONSONANTS ? sound : null;
  let joined = '';
  for (let taken = 1; taken <= MOST_PIECES && at + taken <= heard.length; taken += 1) {
    joined += heard[at + taken - 1]!.word;
    // One word heard may differ a little; pieces run together must spell the word.
    const spelled = taken === 1 ? nearly(joined, wanted) : joined === wanted;
    if (!spelled && (bySound === null || soundOf(joined) !== bySound)) continue;
    const end = phraseEnd(heard, at + taken, target, index + 1, alone);
    if (end !== null) return end;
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
