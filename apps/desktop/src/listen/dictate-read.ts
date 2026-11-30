import type { AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { dictateEnd, mayBeLoneSave, SAVE_AGAIN_MAX_MS, SAVE_HINT } from './dictate';
import { readSpeech } from './read';

/**
 * Reads one stretch heard while dictating into a note (D-135). It is apart
 * from the page so that it can be tested without one.
 *
 * The stretch is first read as any other. A short one that could be "save"
 * said alone, and was not written as a word that ends dictation, is read once
 * more with the save words shown to the model. That second reading is kept
 * only when it is exactly a save word; otherwise the first stands. It can
 * never turn a stretch into "cancel", which would drop the draft, and a long
 * stretch is never read that way: shown the words, the model writes them for
 * other talk too.
 */

const SAMPLE_RATE = 16_000;

export async function readDictation(
  asr: AutomaticSpeechRecognitionPipeline,
  audio: Float32Array,
  language: string,
  words: readonly string[],
): Promise<string> {
  const first = await readSpeech(asr, audio, { language, words });
  if ((audio.length / SAMPLE_RATE) * 1000 > SAVE_AGAIN_MAX_MS || !mayBeLoneSave(first)) return first;
  const hinted = await readSpeech(asr, audio, { language, words: SAVE_HINT });
  return dictateEnd(hinted) === 'save' ? hinted : first;
}
