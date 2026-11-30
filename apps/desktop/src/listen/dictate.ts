/**
 * The fixed words of dictation into a note (D-130). Used only by the voice
 * session in the main process, like the words that answer a confirmation.
 *
 * Each must be all that was said in one stretch. A start word only turns what
 * is heard next into dictation for the note that is open: it is no request,
 * reaches no model and answers nothing. An end word only tells the note's
 * screen to save or drop its own draft. English only; in another language
 * dictation is started and ended with the buttons.
 */

export const DICTATE_START_WORDS: readonly string[] = ['dictate', 'start dictating', 'start dictation', 'take dictation'];

/** Left out on purpose: "yes", "okay" and "confirm", which answer a confirmation. */
export const DICTATE_SAVE_WORDS: readonly string[] = ['save', 'save it', 'save note', 'save the note', 'done', 'done dictating'];

/**
 * What the speech model has written for a save word said alone (D-133). A
 * short word with nothing around it is the hardest thing for it to read. Each
 * still has to be all that was said, so "a safe place for the keys" is the note's.
 */
export const DICTATE_SAVE_MISHEARD: readonly string[] = ['safe', 'safe it', 'saved', 'save in', 'safe note', 'safe the note'];

/**
 * A save word said alone is read a second time (D-135). The speech model
 * wrote the owner's lone "save" as "See you", "same", "Seeb", "soon" or "soup"
 * in 11 of 12 tries, and as "Save." in all 12 once shown these words.
 */
export const SAVE_HINT: readonly string[] = ['save', 'save note'];
/** Only a stretch this short is read again; the owner's lone "save" was under a second. */
export const SAVE_AGAIN_MAX_MS = 1200;

/** How the speech model marks a sound that is not speech; shown the save words, it may write them for one. */
const SOUND_TAG = /[[\]()*♪♫]/;
/** The longest first reading, in letters, that may still be a lone "save": "see you" is six. */
const LONE_SAVE_LETTERS = 8;

export const DICTATE_DISCARD_WORDS: readonly string[] = ['cancel', 'never mind', 'nevermind', 'discard', 'discard it'];

const START = new Set(DICTATE_START_WORDS);
const SAVE = new Set([...DICTATE_SAVE_WORDS, ...DICTATE_SAVE_MISHEARD]);
const DISCARD = new Set(DICTATE_DISCARD_WORDS);

/** Lower case, letters and single spaces only: "Save it." is "save it". */
function plain(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Whether a stretch, as first written, could be a save word said alone, and
 * so is worth a second reading: a few letters that begin with the sound
 * "save" begins with, and not already a word that ends dictation. Every way
 * the owner's "save" was written is such ("See you", "same", "S.A.P."). A
 * noise the model wrote as "Okay" or "Thank you" is never read again, nor one
 * it wrote as a sound in brackets or music notes ("[Silence]", "(sighs)"), nor a longer line
 * of the note. A short line that begins with "s", such as "Sugar.", is read
 * again and keeps its first reading unless the second is a save word (D-135).
 */
export function mayBeLoneSave(text: string): boolean {
  if (dictateEnd(text) !== null || SOUND_TAG.test(text)) return false;
  const letters = plain(text).replace(/ /g, '');
  return letters.startsWith('s') && letters.length <= LONE_SAVE_LETTERS;
}

export function isDictateStart(text: string): boolean {
  return START.has(plain(text));
}

/** Whether the stretch ends dictation, and how. Anything else is dictation itself. */
export function dictateEnd(text: string): 'save' | 'discard' | null {
  const said = plain(text);
  if (SAVE.has(said)) return 'save';
  if (DISCARD.has(said)) return 'discard';
  return null;
}
