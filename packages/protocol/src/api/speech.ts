import { z } from 'zod';
import { WAKE_PHRASE_LIMIT } from './core';

/** The languages offered for listening, by their two-letter codes. */
export const LISTEN_LANGUAGES = {
  en: 'English',
  fr: 'French',
  de: 'German',
  es: 'Spanish',
  it: 'Italian',
  pt: 'Portuguese',
  nl: 'Dutch',
  hi: 'Hindi',
  ta: 'Tamil',
  ja: 'Japanese',
  ko: 'Korean',
  zh: 'Chinese',
} as const;
export const ListenLanguage = z.enum(Object.keys(LISTEN_LANGUAGES) as [keyof typeof LISTEN_LANGUAGES]);
export type ListenLanguage = z.infer<typeof ListenLanguage>;

/**
 * The voices that came with the app's voice model (D-108), by their file
 * names. The first letter says the accent: a for American, b for British.
 */
export const MODEL_VOICES = {
  af_heart: 'Heart, American',
  af_bella: 'Bella, American',
  am_michael: 'Michael, American',
  am_fenrir: 'Fenrir, American',
  bf_emma: 'Emma, British',
  bm_george: 'George, British',
} as const;
export const ModelVoice = z.enum(Object.keys(MODEL_VOICES) as [keyof typeof MODEL_VOICES]);
export type ModelVoice = z.infer<typeof ModelVoice>;

/** The most sentences one request may hand the speaking window, and the longest one. */
export const SPEAK_SENTENCES_LIMIT = 50;
export const SPEAK_SENTENCE_LIMIT = 2000;

/** How many sentences one stretch of reading aloud can be counted to. */
export const SPEAK_DONE_LIMIT = 100_000;

/**
 * Whether the speaking window is speaking, whether its model failed, and how
 * many of the sentences it was given since it began it has read to the end
 * (D-125), so a stopped reply can be read on. Never text.
 */
export const SpeakState = z.object({
  speaking: z.boolean(),
  problem: z.enum(['model']).nullable(),
  done: z.number().int().min(0).max(SPEAK_DONE_LIMIT),
});
export type SpeakState = z.infer<typeof SpeakState>;

/**
 * What the speaking window's page may tell the host: whether it has finished,
 * and with which "say" (`seq`, the host's own count), so that a late report
 * about earlier sentences is not taken for one about the latest.
 */
export const SpeakPageState = z
  .object({ seq: z.number().int().min(0), ...SpeakState.shape })
  .strict();

/** How many notices the reminder card shows at once; later ones wait their turn (D-121). */
export const CARD_LIMIT = 4;
/** How much of a due reminder is read aloud after the chime (D-122). */
export const ALERT_SENTENCES_LIMIT = 6;
export const ALERT_SENTENCE_LIMIT = 300;

/**
 * What the reminder card's page is given to show. The key is the host's own
 * count, never a reminder's id, and the text is shown as text.
 */
export const CardView = z
  .object({
    cards: z
      .array(
        z
          .object({
            key: z.string().min(1).max(32),
            title: z.string().max(120),
            body: z.string().max(600),
            /** A reminder can be snoozed; a birthday can only be closed. */
            snooze: z.boolean(),
          })
          .strict(),
      )
      .max(CARD_LIMIT),
    /** How many more are waiting behind the ones shown. */
    more: z.number().int().min(0),
  })
  .strict();
export type CardView = z.infer<typeof CardView>;

/** The sound the card's page is asked to make: a chime, words in one of the Mac's voices, or one then the other. */
export const CardSound = z
  .object({
    seq: z.number().int().min(0),
    chime: z.boolean(),
    say: z.array(z.string().min(1).max(ALERT_SENTENCE_LIMIT)).max(ALERT_SENTENCES_LIMIT),
    voice: z.string().min(1).max(200).nullable(),
    rate: z.number().min(0.5).max(2),
  })
  .strict();
export type CardSound = z.infer<typeof CardSound>;

/** All the card's page may tell the host: which button was pressed on which card, or that a sound has ended. */
export const CardReport = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('done'), key: z.string().min(1).max(32) }).strict(),
  z.object({ kind: z.literal('snooze'), key: z.string().min(1).max(32) }).strict(),
  z.object({ kind: z.literal('sounded'), seq: z.number().int().min(0) }).strict(),
]);
export type CardReport = z.infer<typeof CardReport>;

/**
 * What the voice session is doing (D-113). `approvalId` names the request
 * being confirmed aloud, or the one that needs a click; `again` is the second
 * time of asking.
 */
export const VoiceState = z
  .object({
    state: z.enum(['off', 'waiting', 'request', 'replying', 'follow-up', 'confirming', 'needs-click', 'dictating']),
    approvalId: z.string().min(1).max(64).nullable(),
    again: z.boolean(),
  })
  .strict();
export type VoiceState = z.infer<typeof VoiceState>;

/**
 * The name that wakes the assistant: two to four words of letters, such as
 * "Hey Assistant" (D-111). Kept plain, so that it can be compared with what
 * the wake model hears.
 */
export const WakePhrase = z
  .string()
  .trim()
  .max(WAKE_PHRASE_LIMIT)
  .regex(/^\p{L}[\p{L}']*(?: \p{L}[\p{L}']*){1,3}$/u);

/**
 * A name or word the speech model is told to expect (D-115): letters, with
 * spaces, hyphens and apostrophes inside it, and nothing else. It is shown to
 * the model as text, so it is kept to what a name can be.
 */
export const ListenWord = z
  .string()
  .trim()
  .min(2)
  .max(40)
  .regex(/^\p{L}[\p{L}\p{M}' -]*$/u);
export const LISTEN_WORDS_LIMIT = 50;
export const ListenWords = z.array(ListenWord).max(LISTEN_WORDS_LIMIT);

/** What the listening window can be doing, and what stopped it, if anything did. */
export const ListenState = z.object({
  /** `hearing`: listening, and someone is speaking now. */
  state: z.enum(['loading', 'listening', 'hearing', 'off']),
  problem: z.enum(['microphone', 'model']).nullable(),
});
export type ListenState = z.infer<typeof ListenState>;
