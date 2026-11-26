import { ALERT_SENTENCE_LIMIT, ALERT_SENTENCES_LIMIT } from '@assistant/protocol';
import { speakableSentences } from '../renderer/src/lib/speakable';
import { realTimers, type Timers } from './voice-session';

/**
 * The sound of a due reminder (D-122): a chime, then the reminder read aloud.
 * One at a time, and never over anything else: it waits while a reply is
 * being read, while a request is being taken or while a confirmation is
 * waiting for its answer, and the microphone is off for as long as it sounds,
 * so the app does not hear itself.
 *
 * Like the voice session it reaches everything through the actions it is
 * given, so it can be tested without Electron.
 */

/** How often to look again while something else is being said or heard. */
export const QUIET_CHECK_MS = 1_000;
/** After this long it sounds anyway: a reminder that never rings is worse than one that interrupts. */
export const QUIET_WAIT_MS = 60_000;
/** One reminder's sound is given up on after this, so a page that never answers cannot hold the microphone off. */
export const SOUND_CAP_MS = 45_000;
/** More than this waiting to sound, and the oldest are dropped; their cards still show. */
const QUEUE_LIMIT = 20;

export interface AlertActions {
  /** Nothing is being read aloud and nothing is being listened to for a request or an answer. */
  quiet(): boolean;
  /** The microphone off before the first sound, and free again after the last. */
  hush(on: boolean): void;
  /** The chime, then these sentences if there are any. Settles when it has all been heard. */
  sound(say: string[]): Promise<void>;
  /** Cuts short whatever `sound` started. */
  silence(): void;
  /** Whether reminders are read at all right now: the setting is on and the assistant is not paused. */
  mayRead(): boolean;
}

/**
 * What is read for a reminder: the fixed word, then its own text, with code,
 * addresses and markup left out as for a reply, and never more than a few
 * sentences. The text was written by a model, so it is cut to size here.
 */
export function alertWords(body: string): string[] {
  const sentences = speakableSentences(body, true)
    .map((sentence) => sentence.slice(0, ALERT_SENTENCE_LIMIT).trim())
    .filter((sentence) => sentence !== '');
  return ['Reminder.', ...sentences].slice(0, ALERT_SENTENCES_LIMIT);
}

export class ReminderAlerts {
  readonly #actions: AlertActions;
  readonly #timers: Timers;
  /** Each is a reminder's text, or null for a chime with nothing read after it. */
  #waiting: Array<string | null> = [];
  #sounding = false;
  #waited = 0;
  #retry: unknown = null;
  /** Bumped by stop, so a sound that ends afterwards changes nothing. */
  #run = 0;

  constructor(actions: AlertActions, timers: Timers = realTimers) {
    this.#actions = actions;
    this.#timers = timers;
  }

  /** A notice has come due. `read` is the reminder's text, or null when only the chime is wanted. */
  ring(read: string | null): void {
    this.#waiting.push(read);
    if (this.#waiting.length > QUEUE_LIMIT) this.#waiting.shift();
    this.#next();
  }

  /** Every card has been answered: nothing more needs to be heard. */
  stop(): void {
    this.#waiting = [];
    this.#waited = 0;
    if (this.#retry !== null) this.#timers.clear(this.#retry);
    this.#retry = null;
    if (!this.#sounding) return;
    this.#run += 1;
    this.#sounding = false;
    this.#actions.silence();
    this.#actions.hush(false);
  }

  #next(): void {
    if (this.#sounding || this.#retry !== null || this.#waiting.length === 0) return;
    if (!this.#actions.quiet() && this.#waited < QUIET_WAIT_MS) {
      this.#retry = this.#timers.set(() => {
        this.#retry = null;
        this.#waited += QUIET_CHECK_MS;
        this.#next();
      }, QUIET_CHECK_MS);
      return;
    }
    this.#waited = 0;
    const read = this.#waiting.shift() ?? null;
    const say = read !== null && this.#actions.mayRead() ? alertWords(read) : [];
    const run = (this.#run += 1);
    this.#sounding = true;
    this.#actions.hush(true);
    let cap: unknown = null;
    const finish = (): void => {
      if (cap !== null) this.#timers.clear(cap);
      cap = null;
      if (run !== this.#run) return;
      this.#run += 1;
      this.#sounding = false;
      this.#actions.hush(false);
      this.#next();
    };
    cap = this.#timers.set(() => {
      cap = null;
      if (run === this.#run) this.#actions.silence();
      finish();
    }, SOUND_CAP_MS);
    this.#actions.sound(say).then(finish, finish);
  }
}
