import { z } from 'zod';
import type { Contract } from '../contract';
import { ListenLanguage, ListenState, ListenWords, ModelVoice, SPEAK_SENTENCES_LIMIT, SPEAK_SENTENCE_LIMIT, SpeakState, WakePhrase } from './speech';
import { Id, NoParams } from './shapes';

/**
 * Things only the host application can do, such as starting at login. Served
 * by the host itself rather than the core, and equally closed to the agent.
 */
/** Which look the window wears: the light one, the dark one, or whichever the system is in. */
export const Appearance = z.enum(['system', 'light', 'dark']);
export type Appearance = z.infer<typeof Appearance>;

/**
 * How replies are read aloud and how the app listens. Only the window and the
 * host act on these; the agent can neither read nor change them.
 */
export const SpeechSettings = z.object({
  speakReplies: z.boolean(),
  /** Who reads replies: the Mac's own voices (at first) or the voice model that came with the app (D-107). */
  speaker: z.enum(['mac', 'model']),
  /** The voice model's voice, used while `speaker` is `model`. */
  modelVoice: ModelVoice,
  /** A system voice by its identifier, or null for the system's default voice. */
  voice: z.string().min(1).max(200).nullable(),
  /** 1 is the voice's ordinary pace. */
  speechRate: z.number().min(0.5).max(2),
  /** Whether a due reminder is read aloud after its chime (D-122). On at first. */
  readReminders: z.boolean(),
  /** Whether the app may listen through the microphone and turn speech into text on this Mac. Off at first. */
  listenInApp: z.boolean(),
  /** The language spoken to the assistant. */
  listenLanguage: ListenLanguage,
  /**
   * Listen for the wake phrase whenever the app runs, window open or not
   * (D-112). Off at first, and switched on only after a native dialog.
   */
  alwaysListen: z.boolean(),
  wakePhrase: WakePhrase,
  /** Names and words you say that the speech model should expect (D-115). None at first. */
  listenWords: ListenWords,
  /**
   * Whether a reply read by the natural voice can be stopped by saying a stop
   * word (D-124). On at first; it matters only while the app is listening.
   */
  interruptByVoice: z.boolean(),
  /**
   * Whether a request that would need a click may be read out in full and
   * answered with a spoken yes (D-137). Off at first, switched on only after a
   * native dialog, and never on without always listening.
   */
  approveByVoice: z.boolean(),
});
export type SpeechSettings = z.infer<typeof SpeechSettings>;

export const HostSettings = z.object({
  /** False when running from source, where some settings do not apply. */
  packaged: z.boolean(),
  startAtLogin: z.boolean(),
  appearance: Appearance,
  ...SpeechSettings.shape,
});
export type HostSettings = z.infer<typeof HostSettings>;

export const hostApi = {
  'host.settings.get': { params: NoParams, result: HostSettings },
  'host.settings.setStartAtLogin': {
    params: z.object({ enabled: z.boolean() }).strict(),
    result: HostSettings,
  },
  'host.settings.setAppearance': {
    params: z.object({ appearance: Appearance }).strict(),
    result: HostSettings,
  },
  /** Changes any of the speech settings; the ones left out stay as they are. */
  'host.settings.setSpeech': {
    params: SpeechSettings.partial().strict(),
    result: HostSettings,
  },
  /**
   * Starts listening in the app's own listening window, which turns what you
   * say into text on this Mac (D-102). Refused unless Listen in the app is on
   * and the window is in front. What is heard arrives as `host.listen.heard`.
   */
  'host.listen.start': {
    /**
     * Nothing may be asked for with it: listening for stop words while a reply
     * is read belongs to the voice session in the main process (D-126).
     */
    params: z.object({}).strict(),
    result: ListenState,
  },
  'host.listen.stop': { params: NoParams, result: ListenState },
  /**
   * Starts dictation into the note that is open (D-130). With always listening
   * on, the voice session takes it; otherwise the microphone button's way of
   * listening is used, with the same limits. What is heard arrives as
   * `host.dictate.heard`. Nothing can be asked for with it.
   */
  'host.dictate.start': { params: z.object({}).strict(), result: z.null() },
  'host.dictate.stop': { params: NoParams, result: z.null() },
  /**
   * Reads sentences aloud with the voice model, in the app's hidden speaking
   * window (D-107). Refused unless the natural voice is chosen. The voice is
   * always the one saved in Settings, never the page's choice. Whether it is
   * speaking arrives as `host.speak.state`.
   */
  'host.speak.say': {
    params: z
      .object({
        sentences: z.array(z.string().min(1).max(SPEAK_SENTENCE_LIMIT)).min(1).max(SPEAK_SENTENCES_LIMIT),
        rate: SpeechSettings.shape.speechRate,
      })
      .strict(),
    result: SpeakState,
  },
  /** Stops the voice model at once and drops whatever was waiting. */
  'host.speak.stop': { params: NoParams, result: SpeakState },
  /**
   * The chat says when it starts and stops reading aloud, with either voice,
   * so the voice session keeps the microphone off meanwhile (D-113). Getting
   * this wrong can only open the microphone early or late; it approves nothing.
   */
  'host.voice.speaking': { params: z.object({ speaking: z.boolean() }).strict(), result: z.null() },
  /**
   * The chat says that it has read a request out to its last word (D-137).
   * A request read out in full is listened to for its yes only after this,
   * and in silence: the end of some other reading is not taken for it. It
   * answers nothing. Getting it wrong can only open the microphone early for
   * a request the core already marked for a spoken answer.
   */
  'host.voice.readOut': { params: z.object({ id: Id }).strict(), result: z.null() },
} satisfies Contract;

export type HostApi = typeof hostApi;
