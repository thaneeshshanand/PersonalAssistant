import type { AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { earlierText, startTokens, wordsText, type Marks } from './prompt';

/**
 * Turns one stretch of sound into text with the speech model. It is apart
 * from the page so that the listening trial reads exactly as the app does.
 */

export interface ReadOptions {
  language: string;
  /** Words the model should expect: names, and words of the app's own. */
  words?: readonly string[];
  /** What was heard just before, if it bears on this stretch. */
  earlier?: string;
  /** Most tokens the model may give. */
  maxNewTokens?: number;
}

const textOf = (output: unknown): string => {
  const result = output as { text: string } | Array<{ text: string }>;
  return (Array.isArray(result) ? result.map((part) => part.text).join(' ') : result.text).trim();
};

/**
 * What the model writes for sound with no speech in it: a noise, a hum, typing.
 * Measured on 25 Nov 2026, every such stretch came back as the one word "you".
 * Nobody says only that to an assistant, so it counts as nothing heard.
 */
export const nothingSaid = (text: string): boolean => /^[^\p{L}]*you[^\p{L}]*$/iu.test(text);

/** The model reads at most this many tokens in all, shown and written together. */
const MODEL_TOKENS = 448;

export async function readSpeech(asr: AutomaticSpeechRecognitionPipeline, audio: Float32Array, options: ReadOptions): Promise<string> {
  const text = await write(asr, audio, options);
  return nothingSaid(text) ? '' : text;
}

async function write(asr: AutomaticSpeechRecognitionPipeline, audio: Float32Array, options: ReadOptions): Promise<string> {
  const shownWords = wordsText(options.words ?? []);
  const shownEarlier = earlierText(options.earlier ?? '');
  if (shownWords === '' && shownEarlier === '') {
    // Nothing to show the model: the library's own way, as it was measured (D-103).
    const plain: Record<string, unknown> = { language: options.language, task: 'transcribe' };
    if (options.maxNewTokens) plain['max_new_tokens'] = options.maxNewTokens;
    return textOf(await asr(audio, plain));
  }
  // The library has no way to show the model words, so its two steps are
  // taken by hand: sound to features, then features to tokens from our start.
  const tokenizer = asr.tokenizer;
  const [previous, start, language, task, noTimestamps] = tokenizer.convert_tokens_to_ids([
    '<|startofprev|>',
    '<|startoftranscript|>',
    `<|${options.language}|>`,
    '<|transcribe|>',
    '<|notimestamps|>',
  ]) as number[];
  const marks = [previous, start, language, task, noTimestamps];
  if (marks.some((mark) => typeof mark !== 'number')) throw new Error('The speech model has no such language.');
  const encode = (text: string): number[] => (text === '' ? [] : tokenizer.encode(text, { add_special_tokens: false }));
  const from = startTokens(
    { previous, start, language, task, noTimestamps } as Marks,
    encode(shownWords),
    encode(shownEarlier),
  );
  const inputs = (await asr.processor(audio)) as { input_features: unknown };
  const room = MODEL_TOKENS - from.length - 1;
  const output = (await asr.model.generate({
    inputs: inputs.input_features,
    decoder_input_ids: from,
    max_new_tokens: Math.min(options.maxNewTokens ?? room, room),
  } as never)) as unknown as { tolist(): Array<Array<number | bigint>> };
  // Only what the model wrote is kept; what it was shown is left out.
  const written = (output.tolist()[0] ?? []).slice(from.length).map(Number);
  return tokenizer.decode(written, { skip_special_tokens: true }).trim();
}
