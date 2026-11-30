import type { VoiceState } from '@assistant/protocol';
import type { Heard } from './listening';
import { dictateEnd, isDictateStart } from '../listen/dictate';
import { isResume } from '../listen/resume';

/**
 * The voice session (D-113): what always listening does, from hearing the
 * wake phrase to the follow-up after a reply. It lives in the main process
 * because the chat page's timers cannot be trusted while its window is hidden.
 *
 * It owns the microphone. It is off while the assistant is paused and while
 * a confirmation, a reminder or a Mac voice is being read aloud, so the app
 * does not hear itself. While a reply is under way it hears stop words only,
 * with echo cancelling on, and only when the natural voice is the one that
 * reads: a stop word ends the reply and nothing else heard then is taken
 * (D-124). It never
 * approves anything itself: a spoken yes is only passed to the core, which
 * refuses it for any request not marked for a spoken answer (D-109), and the
 * words that count as yes or no are a fixed list matched here, never in a page.
 *
 * Dictation into a note (D-130) is a state of its own. It starts on a fixed
 * word or the note's Dictate button, never on anything the assistant does.
 * While it lasts, what is heard goes to the open note's draft and nowhere
 * else: it is no request and no answer. Fixed words end it.
 *
 * The wait for a request, after the phrase alone or after a reply, ends on
 * the clock or on a closing word said alone; after a reply, a filler said
 * alone is ignored, since typing is written as one. When it ends, what the page is
 * still reading is dropped, so nothing heard without the phrase is taken as
 * having followed it; a sentence under way just then is waited for once (D-134).
 *
 * Everything outside it (the listening window, the chat, the menu bar, the
 * core) is reached through the actions it is given, and time through the
 * timers it is given, so all of it can be tested without Electron.
 */

/** After the phrase alone, or after a reply: how long the next words count without the phrase. */
export const REQUEST_WINDOW_MS = 8_000;
/** How long a spoken confirmation waits for its answer once it has been read out. */
export const ANSWER_WINDOW_MS = 8_000;
/** If the chat never says it has read the confirmation out, listen for the answer anyway after this. */
export const READ_BACK_CAP_MS = 15_000;
/** After a reply ends, how long to wait for the chat to start reading it aloud. */
export const REPLY_START_GRACE_MS = 2_000;
/** The microphone stays off at most this long for one stretch of reading aloud. */
export const SPEAKING_CAP_MS = 120_000;
/** A turn that never ends (refused, or lost) returns the session to waiting after this. */
export const REPLY_CAP_MS = 6 * 60_000;
/** Without a request for this long, the speech model is let go by reopening the listening window (D-113). */
export const RELEASE_AFTER_MS = 10 * 60_000;

/**
 * After a stretch of speech ends, how long its words may take to arrive: the
 * speech model reads it, and may first have to load (D-134).
 */
export const READ_GRACE_MS = 5_000;
/** A sentence under way when the wait for a request ends is waited for at most this long (D-134). */
export const HOLD_CAP_MS = 30_000;

/** Dictation ends by itself when nothing has been heard for this long; the draft stays unsaved. */
export const DICTATION_QUIET_MS = 60_000;

const APPROVE = new Set(['yes', 'yes please', 'yup', 'confirm', 'confirmed', 'approve', 'approved']);
const DENY = new Set(['no', 'cancel', 'stop']);
/** A request that is only one of these is dropped and never reaches the chat. */
const NEVER_MIND = new Set(['cancel', 'never mind', 'nevermind']);

/**
 * What you say to end a conversation (D-134). When one is all that was said
 * where a request was waited for, the wait ends and nothing is sent: without
 * them "nothing, thank you" was a request, its reply opened the wait again,
 * and so on. Not "no" alone, which can answer a question the assistant
 * asked; a bare "okay" after a reply is a filler, below. "Thank you" and
 * "bye" are also what the speech model tends to write for a noise, which now
 * ends the wait instead of starting a turn.
 */
export const CLOSING_WORDS: readonly string[] = [
  'nothing',
  'nothing else',
  'nothing thank you',
  'nothing thanks',
  'no thank you',
  'no thanks',
  'leave it',
  'leaving it',
  'thats all',
  'that is all',
  'thats it',
  'that is it',
  'thats all thank you',
  'thats all thanks',
  'thank you',
  'thanks',
  'im good',
  'i am good',
  'bye',
  'goodbye',
  'good bye',
];
const CLOSING = new Set(CLOSING_WORDS);

/**
 * What the speech model writes for typing, and what is said only to fill a
 * pause (D-134). A minute of the owner's typing, heard as the microphone is
 * when it has just opened, came back as "Okay." in eleven stretches of
 * twelve. After a reply the microphone opens by itself, so there a stretch
 * that is only one of these is no request: nothing is sent and the wait runs
 * on. After the wake phrase it is still sent, since that was said on purpose.
 */
export const FILLER_WORDS: readonly string[] = ['okay', 'ok', 'hmm', 'oh'];
const FILLER = new Set(FILLER_WORDS);

/** Lower case, letters and single spaces only, apostrophes dropped: "Yes, please." is "yes please", "That's all." is "thats all". */
function plain(text: string): string {
  return text
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The whole answer must be one of the fixed words; anything else is no answer (D-113). */
export function answerOf(text: string): 'approve' | 'deny' | null {
  const said = plain(text);
  if (APPROVE.has(said)) return 'approve';
  if (DENY.has(said)) return 'deny';
  return null;
}

export function isNeverMind(text: string): boolean {
  return NEVER_MIND.has(plain(text));
}

/** The whole of what was said must be one of the closing words (D-134). */
export function isClosing(text: string): boolean {
  return CLOSING.has(plain(text));
}

/** The whole of what was heard must be one filler (D-134). */
export function isFiller(text: string): boolean {
  return FILLER.has(plain(text));
}

export interface VoiceSessionActions {
  /** Listen in wake mode (only what follows the phrase), for stop words only, or to every stretch. */
  /**
   * `shortWords` is set while a fixed word said alone is what is waited for
   * (an answer to a confirmation, a word that ends dictation), so that a
   * short one is not dropped as too brief to be speech (D-133).
   * `saveAgain` is set only while dictating in English: a short stretch that
   * could be "save" said alone is then read a second time (D-135). It is
   * never set while a confirmation waits: a yes is written only when heard.
   */
  listen(mode: 'wake' | 'speech' | 'interrupt', shortWords: boolean, saveAgain: boolean): void;
  /** The microphone off; the listening window and its models stay. */
  mute(): void;
  /** Close the listening window, letting the speech model's memory go. */
  release(): void;
  beep(): void;
  /** Stop the reading of the reply; the chat keeps what is left of it (D-124, D-125). */
  interrupt(): void;
  /** Read on the reply that was stopped. Nothing is sent to anyone (D-125). */
  resume(): void;
  show(state: VoiceState): void;
  /** Select the chat section, without showing or focusing the window. */
  toChat(): void;
  /**
   * Hand a heard request to the chat, to be sent at once as spoken. `afterWake`
   * is true when it followed the wake phrase and false for a follow-up to a
   * reply: only the first may leave a chat that has read outside content (D-132).
   */
  send(text: string, afterWake: boolean): void;
  resolveSpoken(id: string, decision: 'approve' | 'deny'): void;
  /** Dictation has begun: the Notes screen takes it for the note that is open (D-130). */
  dictationStarted(): void;
  /** One stretch of dictation, for the open note's draft. Never a request. */
  dictate(text: string): void;
  /** Dictation is over: save or drop the draft on a fixed word, or leave it as it is. */
  dictationEnded(outcome: 'save' | 'discard' | 'stopped'): void;
  /**
   * Drop whatever is still being read from the microphone. Called as dictation
   * ends, so its last words are never taken as a request (D-130).
   */
  dropHeard(): void;
}

export interface Timers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const realTimers: Timers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

type State = VoiceState['state'];

export class VoiceSession {
  readonly #actions: VoiceSessionActions;
  readonly #timers: Timers;
  #enabled = false;
  #paused = false;
  #english = true;
  /** A reply may be stopped by voice: the setting is on and the natural voice reads (D-124). */
  #interruptible = false;
  #state: State = 'off';
  #approvalId: string | null = null;
  /**
   * A request that needs a click and has not been answered yet. Its one
   * sentence has been read and the session is back to following the reply,
   * but what it shows stays "needs a click" until the request is answered (D-137).
   */
  #awaitingClick: string | null = null;
  #again = false;
  /** Confirming: the request is still being read out, so nothing is heard yet. */
  #readingBack = false;
  /** The request being confirmed is one read out in full, whose yes stands in for reading the card (D-137). */
  #fullReadOut = false;
  /** The chat has said it read that request out to its last word. */
  #readOutHeard = false;
  /** Replying: the turn has ended and the session waits for the reading aloud to end. */
  #replyEnded = false;
  #pageSpeaking = false;
  #voiceSpeaking = false;
  /** A due reminder is sounding: its chime, and its words if they are read (D-122). */
  #alertSounding = false;
  /** A reply was stopped by voice and can still be read on (D-125). */
  #stopped = false;
  /** The turn of the last request has not ended yet. */
  #turnLive = false;
  /**
   * Turn ends still to come that belong to a stopped reply, not to the request
   * now under way: a new request ends the stopped turn, and that end arrives
   * after the session has moved on.
   */
  #staleEnds = 0;
  #mic: 'off' | 'wake' | 'speech' | 'interrupt' = 'off';
  /** Whether the microphone was last asked to keep short words (D-133). */
  #shortWords = false;
  #saveAgain = false;
  /** The speech model has been used since the listening window was last opened. */
  #usedSpeech = false;
  /** A stretch of speech is open on the listening page. */
  #hearing = false;
  /** The wait for a request has run out and is held open for a sentence under way (D-134). */
  #held = false;
  #timer: unknown = null;
  #speakingCap: unknown = null;
  #releaseTimer: unknown = null;
  /** Runs while the words of a stretch that has just ended may still arrive. */
  #readTimer: unknown = null;

  constructor(actions: VoiceSessionActions, timers: Timers = realTimers) {
    this.#actions = actions;
    this.#timers = timers;
  }

  get state(): State {
    if (!this.#enabled || this.#paused) return 'off';
    return this.#state === 'replying' && this.#awaitingClick !== null ? 'needs-click' : this.#state;
  }

  /** Always listening switched on, or the app started with it on. */
  enable(options: { english: boolean; interruptible?: boolean }): void {
    this.#english = options.english;
    this.#interruptible = options.interruptible === true;
    if (this.#enabled) return;
    this.#enabled = true;
    this.#go('waiting');
  }

  /** Always listening switched off, or Stop listening. */
  disable(): void {
    if (!this.#enabled) return;
    if (this.#state === 'dictating') this.#actions.dictationEnded('stopped');
    this.#enabled = false;
    this.#stopped = false;
    this.#turnLive = false;
    this.#staleEnds = 0;
    this.#clearAll();
    this.#state = 'off';
    this.#approvalId = null;
    this.#mic = 'off';
    this.#awaitingClick = null;
    this.#shortWords = false;
    this.#saveAgain = false;
    this.#actions.mute();
    this.#actions.release();
    this.#usedSpeech = false;
    this.#publish();
  }

  setPaused(paused: boolean): void {
    if (paused === this.#paused) return;
    this.#paused = paused;
    if (!this.#enabled) return;
    if (paused) {
      if (this.#state === 'dictating') {
        this.#actions.dictationEnded('stopped');
        // Resumed straight away, its last words must not be taken as following the wake phrase.
        this.#actions.dropHeard();
      }
      // Pausing stops every turn; their ends are no longer waited for.
      this.#stopped = false;
      this.#turnLive = false;
      this.#staleEnds = 0;
      this.#clearAll();
      this.#state = 'waiting';
      this.#approvalId = null;
      this.#awaitingClick = null;
      this.#applyMic();
      this.#publish();
    } else {
      this.#go('waiting');
    }
  }

  /** What the listening window heard, already checked by the listening module. */
  heard(heard: Heard): void {
    if (!this.#active()) return;
    if (heard.stop) {
      // A stop word only ever stops a reply. It is no request and no answer.
      if (this.#state === 'replying' && this.#mic === 'interrupt') this.#interrupted();
      return;
    }
    const text = heard.text.trim();
    switch (this.#state) {
      case 'waiting': {
        if (!heard.woke) return;
        if (text === '') {
          this.#actions.beep();
          this.#actions.toChat();
          this.#go('request');
          return;
        }
        this.#usedSpeech = true;
        if (isNeverMind(text) || isClosing(text)) return;
        if (this.#startsDictation(text)) return this.#dictate();
        this.#actions.toChat();
        if (this.#resumes(text)) this.#resume();
        else this.#request(text, true);
        return;
      }
      case 'request':
      case 'follow-up': {
        if (text === '') return;
        // After a reply, a filler alone is most likely typing: it reaches no one and changes nothing (D-134).
        if (this.#state === 'follow-up' && isFiller(text)) return;
        // Said alone, these end the wait and reach no one (D-134).
        if (isNeverMind(text) || isClosing(text)) {
          this.#go('waiting');
          return;
        }
        if (this.#startsDictation(text)) return this.#dictate();
        this.#actions.toChat();
        if (this.#resumes(text)) this.#resume();
        else this.#request(text, this.#state === 'request');
        return;
      }
      case 'dictating': {
        if (text === '') return;
        this.#dictationQuiet();
        // The words that end it are fixed and must be all that was said; the rest is the note's.
        const end = this.#english ? dictateEnd(text) : null;
        if (end !== null) this.#endDictation(end);
        else this.#actions.dictate(text);
        return;
      }
      case 'confirming': {
        if (this.#readingBack || this.#approvalId === null || text === '') return;
        const answer = answerOf(text);
        if (answer !== null) {
          this.#answer(answer);
          return;
        }
        if (!this.#again) {
          // Asked once more; a second answer that is not on the list is a no.
          this.#again = true;
          this.#startReadBack();
          this.#applyMic();
          this.#publish();
          return;
        }
        this.#answer('deny');
        return;
      }
      default:
        return;
    }
  }

  /**
   * The listening page says a stretch of speech has started or ended. It only
   * moves the end of the wait for a request, so that a sentence under way is
   * not cut in half (D-134). It is no request and no answer.
   */
  hearing(on: boolean): void {
    if (on === this.#hearing) return;
    this.#hearing = on;
    if (on || !this.#active() || (this.#state !== 'request' && this.#state !== 'follow-up')) return;
    // Held already, with the time for its words running: a later stretch does not lengthen it.
    if (this.#held && this.#readTimer !== null) return;
    // The stretch has ended; its words are being read and may still arrive.
    const state = this.#state;
    this.#clear('readTimer');
    this.#readTimer = this.#timers.set(() => {
      this.#readTimer = null;
      // Held for this one sentence only: a stretch that began after it is not waited for.
      if (this.#held && this.#state === state) this.#go('waiting');
    }, READ_GRACE_MS);
  }

  /**
   * The Dictate button on an open note. Only from rest: never over a request,
   * a reply or a confirmation. Returns whether dictation began.
   */
  dictate(): boolean {
    if (!this.#active() || this.#speakingNow()) return false;
    if (this.#state !== 'waiting' && this.#state !== 'request' && this.#state !== 'follow-up') return false;
    this.#dictate();
    return true;
  }

  /** The note's screen ended dictation: its button, or no note was open. */
  endDictation(): void {
    if (this.#active() && this.#state === 'dictating') this.#endDictation('stopped');
  }

  /**
   * Whether a due reminder may sound now: nothing is being read aloud and the
   * session is not in the middle of a request, a reply or a confirmation. True
   * whenever always listening is off or paused and nothing is speaking.
   */
  get quiet(): boolean {
    if (this.#speakingNow()) return false;
    // During dictation too: the microphone is off while it sounds, and dictation goes on after.
    return !this.#active() || this.#state === 'waiting' || this.#state === 'dictating';
  }

  /**
   * The chat (`page`) or the natural voice (`voice`) started or stopped reading
   * aloud, or a due reminder (`alert`) started or stopped sounding.
   */
  speaking(source: 'page' | 'voice' | 'alert', on: boolean): void {
    const before = this.#speakingNow();
    const wasVoice = this.#voiceSpeaking;
    if (source === 'page') this.#pageSpeaking = on;
    else if (source === 'voice') this.#voiceSpeaking = on;
    else this.#alertSounding = on;
    const now = this.#speakingNow();
    // Word that the voice is still speaking, as it finishes each sentence, starts nothing.
    const started = on && (!before || source !== 'voice' || !wasVoice);
    if (started) {
      // The cap counts from the latest thing to start, so one that joins a
      // stretch already under way is never cut short by the earlier one's cap.
      this.#clear('speakingCap');
      this.#speakingCap = this.#timers.set(() => {
        this.#speakingCap = null;
        this.#pageSpeaking = false;
        this.#voiceSpeaking = false;
        this.#alertSounding = false;
        // A request still being read out when the cap ends was never heard to
        // its end, and the microphone would open on the app's own voice
        // reading it. It waits for a click instead (D-137).
        if (this.#active() && this.#state === 'confirming') {
          this.#toReplying(this.#approvalId);
          return;
        }
        this.#stoppedSpeaking();
      }, SPEAKING_CAP_MS);
    }
    if (source === 'alert' && on && this.#active() && this.#state === 'confirming' && this.#fullReadOut) {
      // A reminder sounds while a request is read out in full, or waits for
      // its yes. What was heard of the request can no longer be told (D-137).
      this.#toReplying(this.#approvalId);
      return;
    }
    if (now === before) return;
    if (now) {
      // Whatever is read while a confirmation waits is listened through,
      // never over: an answer counts only once it has ended, and the time for
      // one is not used up meanwhile (D-137).
      if (this.#state === 'confirming') {
        this.#readingBack = true;
        this.#clear('timer');
      }
      this.#applyMic();
      return;
    }
    this.#clear('speakingCap');
    this.#stoppedSpeaking();
  }

  /** A turn has ended: its reply is complete, failed or was stopped. */
  turnFinished(): void {
    if (this.#staleEnds > 0) {
      this.#staleEnds -= 1;
      return;
    }
    // A stopped reply's turn can end while the session is listening for what comes next.
    this.#turnLive = false;
    if (!this.#active() || this.#state !== 'replying') return;
    this.#replyOver();
  }

  /** The turn is over; what is left is the reading of its reply. */
  #replyOver(): void {
    this.#replyEnded = true;
    if (this.#speakingNow()) return;
    // The chat may not have started reading the reply yet.
    this.#setTimer(() => {
      if (this.#state === 'replying' && !this.#speakingNow()) this.#go('follow-up');
    }, REPLY_START_GRACE_MS);
  }

  /** The core asked for approval. Only a request made by a spoken turn is the session's business. */
  approvalRequested(request: { id: string; spokenAnswer: boolean; spokenApproval?: boolean }): void {
    // A request that needs you ends dictation, so that no word meant for it lands in the note.
    if (this.#active() && this.#state === 'dictating') this.#endDictation('stopped');
    if (!this.#active() || this.#state !== 'replying') return;
    this.#approvalId = request.id;
    this.#awaitingClick = null;
    this.#again = false;
    this.#fullReadOut = !request.spokenAnswer && request.spokenApproval === true;
    // The core alone says which requests a spoken yes may answer: a small change
    // (D-109), or one it marked to be read out in full (D-137).
    // Confirmation words exist in English only, so elsewhere a confirmation is a click.
    const aloud = (request.spokenAnswer || request.spokenApproval === true) && this.#english;
    // While a reminder sounds, its words and the request's run together, and
    // its end can cut the read-out short: a request whose yes stands in for
    // reading the card then waits for a click (D-137).
    if (aloud && !(this.#fullReadOut && this.#alertSounding)) {
      this.#state = 'confirming';
      this.#startReadBack();
    } else {
      // Only one fixed sentence is read for it; then it waits for a click.
      this.#state = 'needs-click';
      this.#clear('timer');
      this.#setTimer(() => {
        if (this.#state === 'needs-click') this.#toReplying(this.#approvalId);
      }, READ_BACK_CAP_MS);
    }
    this.#applyMic();
    this.#publish();
  }

  /**
   * Approve by voice was switched off (D-137). A request being read out in
   * full, or waiting for its yes, now needs a click, as the core will hold.
   */
  clickOnly(): void {
    if (this.#active() && this.#state === 'confirming' && this.#fullReadOut) this.#toReplying(this.#approvalId);
  }

  /** The request was answered some other way: clicked, expired or cancelled. */
  approvalResolved(id: string): void {
    if (this.#awaitingClick === id) {
      // Answered with a click, expired or cancelled: the reply is simply followed again.
      this.#awaitingClick = null;
      this.#publish();
      return;
    }
    if (this.#approvalId !== id) return;
    if (this.#state === 'confirming' || this.#state === 'needs-click') this.#toReplying();
    else this.#approvalId = null;
  }

  /** A start word. The words exist in English only. */
  #startsDictation(text: string): boolean {
    return this.#english && isDictateStart(text);
  }

  #dictate(): void {
    this.#usedSpeech = true;
    this.#state = 'dictating';
    this.#approvalId = null;
    this.#awaitingClick = null;
    this.#again = false;
    this.#readingBack = false;
    this.#replyEnded = false;
    this.#held = false;
    this.#clear('readTimer');
    this.#clear('releaseTimer');
    this.#dictationQuiet();
    this.#actions.beep();
    this.#actions.dictationStarted();
    this.#applyMic();
    this.#publish();
  }

  /** Counts the quiet from now. */
  #dictationQuiet(): void {
    this.#setTimer(() => {
      if (this.#state === 'dictating') this.#endDictation('stopped');
    }, DICTATION_QUIET_MS);
  }

  #endDictation(outcome: 'save' | 'discard' | 'stopped'): void {
    this.#actions.dictationEnded(outcome);
    this.#actions.dropHeard();
    this.#actions.beep();
    this.#go('waiting');
  }

  #request(text: string, afterWake: boolean): void {
    this.#usedSpeech = true;
    // A new request is the end of the stopped reply: it is not read on after this.
    this.#stopped = false;
    if (this.#turnLive) this.#staleEnds += 1;
    this.#turnLive = true;
    this.#actions.send(text, afterWake);
    this.#toReplying();
  }

  /** A resume word, said while a stopped reply waits. The words exist in English only. */
  #resumes(text: string): boolean {
    return this.#stopped && this.#english && isResume(text);
  }

  /**
   * "Continue" after a stop: the chat reads the rest of the same reply. No
   * request is sent, and while it is read a stop word can stop it again.
   */
  #resume(): void {
    this.#stopped = false;
    this.#actions.resume();
    this.#toReplying();
    if (!this.#turnLive) this.#replyOver();
  }

  /** `awaitingClick` is a request whose one sentence has been read and that still waits for its click. */
  #toReplying(awaitingClick: string | null = null): void {
    this.#approvalId = null;
    this.#awaitingClick = awaitingClick;
    this.#again = false;
    this.#readingBack = false;
    this.#replyEnded = false;
    this.#held = false;
    this.#clear('readTimer');
    this.#state = 'replying';
    this.#clear('timer');
    this.#setTimer(() => {
      if (this.#state !== 'replying') return;
      // The turn never ended, or never began: its end is no longer waited for.
      this.#turnLive = false;
      this.#staleEnds = 0;
      this.#go('waiting');
    }, REPLY_CAP_MS);
    this.#applyMic();
    this.#publish();
  }

  /** You said a stop word during a reply: it ends, and what you say next is taken without the phrase. */
  #interrupted(): void {
    this.#stopped = true;
    this.#actions.interrupt();
    this.#actions.beep();
    this.#go('follow-up');
  }

  #answer(decision: 'approve' | 'deny'): void {
    const id = this.#approvalId;
    if (id === null) return;
    this.#actions.resolveSpoken(id, decision);
    this.#toReplying();
  }

  /**
   * The chat has read this request out to its last word (D-137). For a
   * request read out in full this, and silence, is what opens the microphone
   * for the answer. That some reading stopped is not enough: it may have been
   * a reminder, the reply before it, or the read-out cut short.
   */
  readOut(id: string): void {
    if (!this.#active() || this.#state !== 'confirming' || this.#approvalId !== id || this.#alertSounding) return;
    this.#readOutHeard = true;
    if (this.#readingBack && !this.#speakingNow()) this.#readBackDone();
  }

  #startReadBack(): void {
    this.#readingBack = true;
    this.#readOutHeard = false;
    this.#awaitReadOut();
  }

  #awaitReadOut(): void {
    this.#clear('timer');
    // A request read out in full can take longer than this; while it is
    // still being read its end is what is waited for (D-137).
    this.#setTimer(() => {
      if (this.#speakingNow()) return;
      // Nothing is known to have been read. A small confirmation is listened
      // for anyway (D-113). A request whose yes stands in for reading the card
      // is not: unread, or read while this session had lost track of the
      // speaking, it waits for a click (D-137).
      if (this.#fullReadOut) this.#toReplying(this.#approvalId);
      else this.#readBackDone();
    }, READ_BACK_CAP_MS);
  }

  #readBackDone(): void {
    if (this.#state !== 'confirming' || !this.#readingBack) return;
    this.#readingBack = false;
    this.#awaitAnswer();
    this.#applyMic();
  }

  /** Silence is no answer, and no answer is a no. */
  #awaitAnswer(): void {
    this.#clear('timer');
    this.#setTimer(() => {
      if (this.#state === 'confirming' && !this.#readingBack) this.#answer('deny');
    }, ANSWER_WINDOW_MS);
  }

  #stoppedSpeaking(): void {
    if (!this.#active()) {
      this.#applyMic();
      return;
    }
    if (this.#state === 'confirming' && this.#readingBack) {
      // Something stopped, but the chat has not said it was this request's
      // read-out: that is waited for a little longer, then left to a click.
      if (this.#fullReadOut && !this.#readOutHeard) this.#awaitReadOut();
      else this.#readBackDone();
      return;
    }
    if (this.#state === 'needs-click') {
      this.#toReplying(this.#approvalId);
      return;
    }
    if (this.#state === 'replying' && this.#replyEnded) {
      this.#go('follow-up');
      return;
    }
    this.#applyMic();
  }

  #go(state: 'waiting' | 'request' | 'follow-up'): void {
    const from = this.#state;
    this.#state = state;
    this.#approvalId = null;
    this.#awaitingClick = null;
    this.#again = false;
    this.#readingBack = false;
    this.#replyEnded = false;
    this.#held = false;
    this.#clear('timer');
    this.#clear('readTimer');
    // The wait for a request is over. What the page is still reading was heard
    // without the wake phrase, and must never arrive as if it had followed it (D-134).
    if (state === 'waiting' && (from === 'request' || from === 'follow-up')) this.#actions.dropHeard();
    if (state !== 'waiting') {
      this.#clear('releaseTimer');
      this.#setTimer(() => this.#windowOver(state), REQUEST_WINDOW_MS);
    } else if (this.#usedSpeech && this.#releaseTimer === null) {
      this.#releaseTimer = this.#timers.set(() => {
        this.#releaseTimer = null;
        if (!this.#active() || this.#state !== 'waiting') return;
        this.#usedSpeech = false;
        this.#mic = 'off';
        this.#shortWords = false;
        this.#saveAgain = false;
        this.#actions.release();
        this.#applyMic();
      }, RELEASE_AFTER_MS);
    }
    this.#applyMic();
    this.#publish();
  }

  /**
   * The wait for a request has run out. If you are in the middle of a
   * sentence, or one has just ended and is still being read, it is waited
   * for: once, and not for long (D-134).
   */
  #windowOver(state: 'request' | 'follow-up'): void {
    if (this.#state !== state) return;
    if (!this.#hearing && this.#readTimer === null) {
      this.#go('waiting');
      return;
    }
    this.#held = true;
    this.#setTimer(() => {
      if (this.#state === state) this.#go('waiting');
    }, HOLD_CAP_MS);
  }

  #active(): boolean {
    return this.#enabled && !this.#paused;
  }

  #speakingNow(): boolean {
    return this.#pageSpeaking || this.#voiceSpeaking || this.#alertSounding;
  }

  /**
   * The microphone as the state wants it. During a reply that may be stopped
   * by voice it hears stop words only, whether or not the reading has begun.
   * Otherwise it is off whenever anything is read aloud.
   */
  #applyMic(): void {
    let wanted: 'off' | 'wake' | 'speech' | 'interrupt' = 'off';
    if (this.#active() && this.#state === 'replying') {
      // Never during a reminder: its words are not a reply's, and it is not echo-cancelled by this rule (D-122).
      if (this.#interruptible && !this.#alertSounding) wanted = 'interrupt';
    } else if (this.#active() && !this.#speakingNow()) {
      if (this.#state === 'waiting') wanted = 'wake';
      else if (this.#state === 'request' || this.#state === 'follow-up' || this.#state === 'dictating') wanted = 'speech';
      else if (this.#state === 'confirming' && !this.#readingBack) wanted = 'speech';
    }
    const shortWords = wanted === 'speech' && (this.#state === 'dictating' || this.#state === 'confirming');
    const saveAgain = wanted === 'speech' && this.#state === 'dictating' && this.#english;
    if (wanted === this.#mic && shortWords === this.#shortWords && saveAgain === this.#saveAgain) return;
    // The microphone starts over, and with it what the page says of speech.
    this.#hearing = false;
    this.#mic = wanted;
    this.#shortWords = shortWords;
    this.#saveAgain = saveAgain;
    if (wanted === 'off') this.#actions.mute();
    else this.#actions.listen(wanted, shortWords, saveAgain);
  }

  #publish(): void {
    const approvalId = this.state === 'off' ? null : (this.#awaitingClick ?? this.#approvalId);
    this.#actions.show({ state: this.state, approvalId, again: this.#again });
  }

  #setTimer(callback: () => void, ms: number): void {
    this.#clear('timer');
    this.#timer = this.#timers.set(() => {
      this.#timer = null;
      callback();
    }, ms);
  }

  #clear(which: 'timer' | 'speakingCap' | 'releaseTimer' | 'readTimer'): void {
    const handle =
      which === 'timer' ? this.#timer : which === 'speakingCap' ? this.#speakingCap : which === 'releaseTimer' ? this.#releaseTimer : this.#readTimer;
    if (handle !== null) this.#timers.clear(handle);
    if (which === 'timer') this.#timer = null;
    else if (which === 'speakingCap') this.#speakingCap = null;
    else if (which === 'releaseTimer') this.#releaseTimer = null;
    else this.#readTimer = null;
  }

  #clearAll(): void {
    this.#clear('timer');
    this.#clear('speakingCap');
    this.#clear('releaseTimer');
    this.#clear('readTimer');
    this.#held = false;
    this.#readingBack = false;
    this.#replyEnded = false;
  }
}
