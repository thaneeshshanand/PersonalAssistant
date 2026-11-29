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
