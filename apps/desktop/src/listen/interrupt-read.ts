import type { AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { HINT_MAX_MS, interruptHint, matchInterrupt, type InterruptOptions } from './interrupt';
import { readSpeech } from './read';

/**
 * Reads one stretch heard while a reply is being read, and gives back its
 * text only when it asks the reply to stop (D-124). It is apart from the page
 * so that the interrupt trial reads exactly as the app does.
 *
 * The stretch is first read plainly. A short one that did not match is read
 * once more with the stop words shown to the model, because echo cancelling
 * clips what is said over the reply and the model then guesses another word.
 * A long stretch is never read that way: shown the words, the model writes
 * them for other talk too.
 */

const SAMPLE_RATE = 16_000;

export async function readInterrupt(
  wake: AutomaticSpeechRecognitionPipeline,
  audio: Float32Array,
  language: string,
  options: InterruptOptions,
  maxNewTokens: number,
): Promise<string | null> {
  const plain = await readSpeech(wake, audio, { language, maxNewTokens });
  if (matchInterrupt(plain, options)) return plain;
  if ((audio.length / SAMPLE_RATE) * 1000 > HINT_MAX_MS) return null;
  const hinted = await readSpeech(wake, audio, { language, maxNewTokens, words: interruptHint(options) });
  return matchInterrupt(hinted, options) ? hinted : null;
}
