import { describe, expect, it } from 'vitest';
import type { AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { DICTATE_DISCARD_WORDS, DICTATE_SAVE_WORDS, dictateEnd, mayBeLoneSave, SAVE_AGAIN_MAX_MS, SAVE_HINT } from '../../src/listen/dictate';
import { readDictation } from '../../src/listen/dictate-read';
import { answerOf } from '../../src/main/voice-session';

/** A stand-in speech model: one text when read plainly, another when shown words. */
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

const SHORT = new Float32Array(16 * (SAVE_AGAIN_MAX_MS - 400));
const LONG = new Float32Array(16 * (SAVE_AGAIN_MAX_MS + 400));

describe('a save word said alone while dictating (D-135)', () => {
  it('reads a short stretch again for each way the owner\'s lone "save" was written', async () => {
    // Measured 29 Nov 2026: 11 of 12 tries came back as one of these.
    for (const written of ['See you.', 'same', 'Same.', 'Seeb.', 'S.A.P.', 'soup.', 'soon.', 'Sim.', 'Sieve.']) {
      const { asr, reads } = model(written, 'Save.');
      expect(await readDictation(asr, SHORT, 'en', []), written).toBe('Save.');
      expect(reads, written).toEqual(['plain', 'hinted']);
    }
  });

  it('keeps the first reading when the second is not exactly a save word', async () => {
    for (const hinted of ['Seeb.', 'Save the date.', 'Thank you.', '']) {
      const { asr } = model('soon.', hinted);
      expect(await readDictation(asr, SHORT, 'en', []), hinted).toBe('soon.');
    }
  });

  it('can never turn a stretch into a word that drops the draft', async () => {
    for (const word of DICTATE_DISCARD_WORDS) {
      const { asr } = model('See you.', word);
      expect(await readDictation(asr, SHORT, 'en', []), word).toBe('See you.');
    }
  });

  it('never reads a long stretch again, which is a line of the note', async () => {
    const { asr, reads } = model('Same again.', 'Save.');
    expect(await readDictation(asr, LONG, 'en', [])).toBe('Same again.');
    expect(reads).toEqual(['plain']);
  });

  it('never reads again a noise, a longer line, or a word that begins another way', async () => {
    // A sound the model marks in brackets is a noise too, whatever letter it begins with.
    for (const written of ['you', 'Okay.', 'Thank you.', 'Bye.', 'Cave.', 'Buy milk.', 'See you soon.', 'Some eggs and bread.', '[Silence]', '(sighs)', '*sniff*', '[static]', '♪ Shh ♪', '']) {
      const { asr, reads } = model(written, 'Save.');
      await readDictation(asr, SHORT, 'en', []);
      expect(reads, written).toEqual(['plain']);
    }
  });

  it('keeps a short line of the note that begins the same way, unless the second reading is a save word', async () => {
    // Read again, since it could be a lone save; the model wrote none of these as "save" when shown it (D-135).
    for (const written of ['Sugar.', 'Salt.', 'Six eggs.', 'Stop.']) {
      const { asr, reads } = model(written, written);
      expect(await readDictation(asr, SHORT, 'en', []), written).toBe(written);
      expect(reads, written).toEqual(['plain', 'hinted']);
    }
  });

  it('takes a word that ends dictation as first written, without a second reading', async () => {
    for (const written of ['Save.', 'Safe.', 'Save it.', 'Cancel.']) {
      const { asr, reads } = model(written, 'Save note.');
      expect(await readDictation(asr, SHORT, 'en', []), written).toBe(written);
      expect(reads, written).toEqual(['plain']);
    }
  });

  it('shows the model only words that save, and none that answers a confirmation', () => {
    for (const word of SAVE_HINT) {
      expect(DICTATE_SAVE_WORDS, word).toContain(word);
      expect(dictateEnd(word), word).toBe('save');
      expect(answerOf(word), word).toBeNull();
    }
  });

  it('says which first readings could be a lone save', () => {
    expect(mayBeLoneSave('See you.')).toBe(true);
    expect(mayBeLoneSave('soon')).toBe(true);
    expect(mayBeLoneSave('Save.')).toBe(false);
    expect(mayBeLoneSave('see you later')).toBe(false);
    expect(mayBeLoneSave('Okay.')).toBe(false);
    expect(mayBeLoneSave('[snoring]')).toBe(false);
    expect(mayBeLoneSave('')).toBe(false);
  });
});
