import { describe, expect, it } from 'vitest';
import { matchInterrupt, STOP_WORDS } from '../../src/listen/interrupt';
import { answerOf } from '../../src/main/voice-session';

const PHRASE = 'Hey Assistant';
const english = { phrase: PHRASE, english: true };

describe('interrupting a reply by voice', () => {
  it('stops on each fixed word, as Whisper writes it', () => {
    for (const word of STOP_WORDS) expect(matchInterrupt(word, english), word).toBe(true);
    for (const heard of ['Stop.', 'Wait!', 'No.', 'Hold on.', "That's enough.", 'Never mind', 'Excuse me?', 'NO']) {
      expect(matchInterrupt(heard, english), heard).toBe(true);
    }
  });

  it('stops on the wake phrase, alone or with words after it', () => {
    expect(matchInterrupt('Hey Assistant.', english)).toBe(true);
    expect(matchInterrupt('Hey assistant, what about Friday?', english)).toBe(true);
  });

  it('stops when a filler comes first, or words come after', () => {
    for (const heard of ['Okay, stop.', 'Oh wait', 'Wait, make it Tuesday.', 'No, the other one', 'Stop stop stop']) {
      expect(matchInterrupt(heard, english), heard).toBe(true);
    }
  });

  it('does not stop on talk that merely has a stop word in it', () => {
    for (const heard of [
      'I can not wait for Friday.',
      'The bus stop is far.',
      'There is no milk.',
      'Okay.',
      'Yes.',
      'You',
      'Thank you.',
      'Nobody called.',
      'Waiting for the report.',
      'Stopped at nine.',
      '',
    ]) {
      expect(matchInterrupt(heard, english), heard).toBe(false);
    }
  });

  it('takes only the wake phrase in a language without stop words', () => {
    const other = { phrase: PHRASE, english: false };
    expect(matchInterrupt('Stop.', other)).toBe(false);
    expect(matchInterrupt('Hey Assistant', other)).toBe(true);
  });

  it('takes only the stop words where there is no wake phrase', () => {
    const handsFree = { phrase: null, english: true };
    expect(matchInterrupt('Wait.', handsFree)).toBe(true);
    expect(matchInterrupt('Hey Assistant', handsFree)).toBe(false);
  });

  it('has no word in the list that could approve a confirmation', () => {
    for (const word of STOP_WORDS) expect(answerOf(word), word).not.toBe('approve');
  });
});
