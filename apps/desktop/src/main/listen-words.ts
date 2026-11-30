import { ListenWord, type ListenLanguage } from '@assistant/protocol';
import { dictateEnd } from '../listen/dictate';
import { answerOf, isClosing, isNeverMind } from './voice-session';

/**
 * The words the speech model is told to expect when listening starts (D-115):
 * the names on your birthdays list, the names and words you gave in Settings,
 * and the app's own words. Only your own words are used. Calendar and file
 * text never is: it is other people's, and a planted title could otherwise
 * lean what the app hears towards words of its choosing.
 */

/** Words of the app's own that the model otherwise mis-hears ("toto"). English only. */
export const APP_WORDS = ['todo', 'todos'] as const;

/** Most words shown to the model. More than this and the earliest stop counting. */
export const SHOWN_WORDS_LIMIT = 60;

/**
 * Every word is checked by its shape, whatever its source. The model leans
 * most on the words listed last, so the app's own come last, yours before
 * them, and birthday names first; when there are too many, birthday names
 * are the ones left out.
 */
export function expectedWords(own: readonly unknown[], birthdayNames: readonly unknown[], language: ListenLanguage): string[] {
  const seen = new Set<string>();
  const checked = (words: readonly unknown[]): string[] =>
    words.flatMap((word) => {
      const parsed = ListenWord.safeParse(word);
      if (!parsed.success) return [];
      // The words that answer a spoken confirmation are never ones to lean
      // towards: the model must write "yes" only when it hears it (D-113).
      // Nor are the words that end dictation: a line of a list must not be heard as "save" (D-130).
      // Nor the words that end a conversation, which send nothing when heard alone (D-134).
      if (answerOf(parsed.data) !== null || isNeverMind(parsed.data) || isClosing(parsed.data) || dictateEnd(parsed.data) !== null) return [];
      const key = parsed.data.toLowerCase();
      if (seen.has(key)) return [];
      seen.add(key);
      return [parsed.data];
    });
  // Checked last to first, so that when a word is given twice the later place is kept.
  const app = language === 'en' ? checked(APP_WORDS) : [];
  const mine = checked(own);
  const names = checked(birthdayNames);
  return [...names, ...mine, ...app].slice(-SHOWN_WORDS_LIMIT);
}
