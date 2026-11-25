/**
 * What the speech model is shown before it reads a stretch of sound: words it
 * should expect, and what was said just before. Whisper takes both as text
 * after a "previous" mark, ahead of its usual start, and leans towards their
 * spelling. It is a nudge, not a rule: the model still writes what it hears.
 *
 * Pure, so it is tested without the model.
 */

/** The model's marks, as token numbers. */
export interface Marks {
  previous: number;
  start: number;
  language: number;
  task: number;
  noTimestamps: number;
}

/** Most tokens of expected words, and of earlier speech, shown to the model. */
export const WORD_TOKENS = 160;
export const EARLIER_TOKENS = 60;
/** The model reads at most 448 tokens in all; what it is shown may take half. */
export const SHOWN_LIMIT = 223;

/**
 * The tokens the model starts from. With nothing to show it is the usual
 * start alone. Both keep their end when there is too much: the model leans
 * most on the expected words listed last, which is where the main process
 * puts the ones that matter most (D-115), and the end of earlier speech is
 * the nearest to what comes next.
 */
export function startTokens(marks: Marks, words: readonly number[], earlier: readonly number[]): number[] {
  const usual = [marks.start, marks.language, marks.task, marks.noTimestamps];
  const shown = [...words.slice(-WORD_TOKENS), ...earlier.slice(-EARLIER_TOKENS)].slice(-SHOWN_LIMIT);
  return shown.length === 0 ? usual : [marks.previous, ...shown, ...usual];
}

/** Expected words as the text the model is shown: a short list, as someone would write one. */
export function wordsText(words: readonly string[]): string {
  const clean = words.map((word) => word.trim()).filter((word) => word !== '');
  return clean.length === 0 ? '' : ` ${clean.join(', ')}.`;
}

/** Earlier speech as the text the model is shown. */
export function earlierText(earlier: string): string {
  const clean = earlier.trim();
  return clean === '' ? '' : ` ${clean}`;
}

/** How long earlier speech still counts as the same train of thought. */
export const EARLIER_MS = 30_000;

/** Remembers the last thing heard, for as long as it is likely to bear on the next. */
export class Earlier {
  private text = '';
  private at = 0;

  note(text: string, now: number): void {
    this.text = text;
    this.at = now;
  }

  recall(now: number): string {
    return now - this.at <= EARLIER_MS ? this.text : '';
  }

  forget(): void {
    this.text = '';
    this.at = 0;
  }
}
