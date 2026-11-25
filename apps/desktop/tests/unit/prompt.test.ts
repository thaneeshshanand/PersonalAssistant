import { describe, expect, it } from 'vitest';
import { nothingSaid } from '../../src/listen/read';
import { Earlier, EARLIER_MS, EARLIER_TOKENS, SHOWN_LIMIT, WORD_TOKENS, earlierText, startTokens, wordsText } from '../../src/listen/prompt';

const marks = { previous: 1, start: 2, language: 3, task: 4, noTimestamps: 5 };
const usual = [2, 3, 4, 5];
const count = (length: number, from: number): number[] => Array.from({ length }, (_, i) => from + i);

describe('what the speech model is shown', () => {
  it('is the usual start alone when there is nothing to show', () => {
    expect(startTokens(marks, [], [])).toEqual(usual);
  });

  it('puts expected words, then earlier speech, before the usual start', () => {
    expect(startTokens(marks, [10, 11], [20, 21])).toEqual([1, 10, 11, 20, 21, ...usual]);
  });

  it('keeps the beginning of too many words and the end of too much earlier speech', () => {
    const tokens = startTokens(marks, count(500, 1000), count(500, 5000));
    expect(tokens).toHaveLength(1 + WORD_TOKENS + EARLIER_TOKENS + usual.length);
    expect(tokens[1]).toBe(1000);
    expect(tokens[WORD_TOKENS]).toBe(1000 + WORD_TOKENS - 1);
    expect(tokens.at(-usual.length - 1)).toBe(5499);
    expect(WORD_TOKENS + EARLIER_TOKENS).toBeLessThanOrEqual(SHOWN_LIMIT);
  });

  it('writes expected words as a short list and leaves out empty ones', () => {
    expect(wordsText(['todo', ' Priya ', ''])).toBe(' todo, Priya.');
    expect(wordsText([])).toBe('');
    expect(earlierText('  Call her at noon. ')).toBe(' Call her at noon.');
    expect(earlierText('   ')).toBe('');
  });

  it('remembers what was heard only for a short while, and forgets when told', () => {
    const earlier = new Earlier();
    expect(earlier.recall(1000)).toBe('');
    earlier.note('Move the meeting', 1000);
    expect(earlier.recall(1000 + EARLIER_MS)).toBe('Move the meeting');
    expect(earlier.recall(1001 + EARLIER_MS)).toBe('');
    earlier.note('Move the meeting', 5000);
    earlier.forget();
    expect(earlier.recall(5001)).toBe('');
  });

  it('takes the lone word the model writes for noise as nothing said', () => {
    for (const text of ['you', 'You.', ' you ', '...you!']) expect(nothingSaid(text), text).toBe(true);
    for (const text of ['Thank you.', 'you there', 'Are you free?', 'your', '']) expect(nothingSaid(text), text).toBe(false);
  });
});
