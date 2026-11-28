import { describe, expect, it } from 'vitest';
import type { AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { HINT_MAX_MS, interruptHint, matchInterrupt, STOP_WORDS } from '../../src/listen/interrupt';
import { readInterrupt } from '../../src/listen/interrupt-read';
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

  it('stops on the phrase with its first word clipped, but not on its name inside other talk', () => {
    for (const heard of ['Dear assistant', 'We are Assistant.', 'Please Assistant.']) {
      expect(matchInterrupt(heard, english), heard).toBe(true);
    }
    for (const heard of ['Assistant', 'King is distant.', 'I asked my assistant', 'The assistant can wait until Friday.']) {
      expect(matchInterrupt(heard, english), heard).toBe(false);
    }
    expect(matchInterrupt('Dear assistant', { phrase: null, english: true })).toBe(false);
  });

  it('shows the model the stop words and the phrase, and nothing else', () => {
    const hint = interruptHint(english);
    expect(hint).toContain('Stop');
    expect(hint).toContain("That's enough");
    expect(hint[hint.length - 1]).toBe(PHRASE);
    expect(hint).toHaveLength(STOP_WORDS.length);
    expect(interruptHint({ phrase: PHRASE, english: false })).toEqual([PHRASE]);
    expect(interruptHint({ phrase: null, english: false })).toEqual([]);
  });

  it('has no word in the list that could approve a confirmation', () => {
    for (const word of STOP_WORDS) expect(answerOf(word), word).not.toBe('approve');
  });
});

/** A stand-in for the wake model: one answer read plainly, another when it is shown words. */
function model(plain: string, hinted: string): { asr: AutomaticSpeechRecognitionPipeline; reads: string[] } {
  const reads: string[] = [];
  const asr = Object.assign(
    async () => {
      reads.push('plain');
      return { text: plain };
    },
    {
      tokenizer: {
        convert_tokens_to_ids: (tokens: string[]) => tokens.map((_, index) => index + 1),
        encode: (text: string) => Array.from(text, () => 9),
        decode: () => hinted,
      },
      processor: async () => ({ input_features: null }),
      model: {
        generate: async () => {
          reads.push('hinted');
          return { tolist: () => [[]] };
        },
      },
    },
  );
  return { asr: asr as unknown as AutomaticSpeechRecognitionPipeline, reads };
}

const SHORT = new Float32Array(16 * (HINT_MAX_MS - 400));
const LONG = new Float32Array(16 * (HINT_MAX_MS + 400));

describe('reading what is said over a reply', () => {
  it('reads a short stretch again with the stop words shown, when the plain reading is not a stop', async () => {
    const { asr, reads } = model('Strong.', 'Stop.');
    expect(await readInterrupt(asr, SHORT, 'en', english, 24)).toBe('Stop.');
    expect(reads).toEqual(['plain', 'hinted']);
  });

  it('takes the plain reading when it is a stop, without a second one', async () => {
    const { asr, reads } = model('Wait, make it Tuesday.', 'Stop.');
    expect(await readInterrupt(asr, LONG, 'en', english, 24)).toBe('Wait, make it Tuesday.');
    expect(reads).toEqual(['plain']);
  });

  it('never shows the model the stop words for a long stretch, which is other talk', async () => {
    const { asr, reads } = model('The dentist is at half past nine.', 'Pause, no.');
    expect(await readInterrupt(asr, LONG, 'en', english, 24)).toBeNull();
    expect(reads).toEqual(['plain']);
  });

  it('gives back nothing when neither reading is a stop', async () => {
    const { asr } = model('Okay.', 'Thank you.');
    expect(await readInterrupt(asr, SHORT, 'en', english, 24)).toBeNull();
  });
});
