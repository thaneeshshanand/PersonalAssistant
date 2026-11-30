import type { VoiceState } from '@assistant/protocol';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  dictateEnd,
  DICTATE_DISCARD_WORDS,
  DICTATE_SAVE_MISHEARD,
  DICTATE_SAVE_WORDS,
  DICTATE_START_WORDS,
  isDictateStart,
} from '../../src/listen/dictate';
import { isResume, RESUME_WORDS } from '../../src/listen/resume';
import {
  ANSWER_WINDOW_MS,
  answerOf,
  CLOSING_WORDS,
  DICTATION_QUIET_MS,
  FILLER_WORDS,
  HOLD_CAP_MS,
  isClosing,
  isFiller,
  READ_BACK_CAP_MS,
  READ_GRACE_MS,
  REPLY_CAP_MS,
  RELEASE_AFTER_MS,
  REPLY_START_GRACE_MS,
  REQUEST_WINDOW_MS,
  SPEAKING_CAP_MS,
  VoiceSession,
  type Timers,
} from '../../src/main/voice-session';

/** Timers the test moves by hand. */
class Clock implements Timers {
  now = 0;
  #next = 0;
  #pending = new Map<number, { at: number; callback: () => void }>();
  set(callback: () => void, ms: number): unknown {
    const id = (this.#next += 1);
    this.#pending.set(id, { at: this.now + ms, callback });
    return id;
  }
  clear(handle: unknown): void {
    this.#pending.delete(handle as number);
  }
  advance(ms: number): void {
    const until = this.now + ms;
    for (;;) {
      const due = [...this.#pending.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.#pending.delete(due[0]);
      this.now = due[1].at;
      due[1].callback();
    }
    this.now = until;
  }
}

let clock: Clock;
let log: string[];
let states: VoiceState[];
/** For each request sent, whether it followed the wake phrase. */
let afterWakes: boolean[];
/** For each time the microphone was asked for: whether short words were to be kept. */
let shortWords: boolean[];
/** For each time the microphone was asked for: whether a lone "save" was to be read a second time. */
let saveAgains: boolean[];
let session: VoiceSession;

beforeEach(() => {
  clock = new Clock();
  log = [];
  states = [];
  afterWakes = [];
  shortWords = [];
  saveAgains = [];
  session = new VoiceSession(
    {
      listen: (mode, short, saveAgain) => {
        log.push(`listen:${mode}`);
        shortWords.push(short);
        saveAgains.push(saveAgain);
      },
      mute: () => log.push('mute'),
      release: () => log.push('release'),
      beep: () => log.push('beep'),
      interrupt: () => log.push('interrupt'),
      resume: () => log.push('resume'),
      show: (state) => states.push(state),
      toChat: () => log.push('chat'),
      send: (text, afterWake) => {
        log.push(`send:${text}`);
        afterWakes.push(afterWake);
      },
      resolveSpoken: (id, decision) => log.push(`resolve:${id}:${decision}`),
      dictationStarted: () => log.push('dictation:started'),
      dictate: (text) => log.push(`dictate:${text}`),
      dictationEnded: (outcome) => log.push(`dictation:${outcome}`),
      dropHeard: () => log.push('drop'),
    },
    clock,
  );
  session.enable({ english: true });
});

const last = (): VoiceState => states.at(-1)!;
/** Hears a request after the phrase, which the session sends. */
const ask = (text = 'add buy milk'): void => session.heard({ text, woke: true });
/** The reply has been read aloud and the turn is over. */
const replyRead = (): void => {
  session.turnFinished();
  session.speaking('page', true);
  session.speaking('page', false);
};

describe('the voice session: waking', () => {
  it('waits in wake mode once switched on', () => {
    expect(log).toEqual(['listen:wake']);
    expect(last()).toEqual({ state: 'waiting', approvalId: null, again: false });
  });

  it('sends what followed the phrase at once, and turns the microphone off for the reply', () => {
    ask();
    expect(log).toEqual(['listen:wake', 'chat', 'send:add buy milk', 'mute']);
    expect(session.state).toBe('replying');
  });

  it('beeps on the phrase alone and takes the next words without it for 8 seconds', () => {
    session.heard({ text: '', woke: true });
    expect(log.slice(1)).toEqual(['beep', 'chat', 'listen:speech']);
    expect(session.state).toBe('request');
    session.heard({ text: 'what is on today', woke: false });
    expect(log.slice(-2)).toEqual(['send:what is on today', 'mute']);
  });

  it('goes back to waiting for the phrase after 8 seconds of silence', () => {
    session.heard({ text: '', woke: true });
    clock.advance(REQUEST_WINDOW_MS);
    expect(session.state).toBe('waiting');
    expect(log.at(-1)).toBe('listen:wake');
  });

  it('never takes text in wake mode that did not follow the phrase', () => {
    session.heard({ text: 'add buy milk', woke: false });
    expect(log).toEqual(['listen:wake']);
  });

  it('drops a request that is only "never mind"', () => {
    ask('Never mind.');
    expect(log).toEqual(['listen:wake']);
    session.heard({ text: '', woke: true });
    session.heard({ text: 'cancel', woke: false });
    expect(log.filter((entry) => entry.startsWith('send'))).toEqual([]);
    expect(session.state).toBe('waiting');
  });
});

describe('the voice session: which requests followed the wake phrase (D-132)', () => {
  it('marks a request after the phrase, in one breath or two, and not a follow-up to a reply', () => {
    ask('what is on my grocery list');
    replyRead();
    session.heard({ text: 'add milk to it', woke: false });
    replyRead();
    clock.advance(REQUEST_WINDOW_MS);
    session.heard({ text: '', woke: true });
    session.heard({ text: 'add milk to my todo list', woke: false });
    expect(afterWakes).toEqual([true, false, true]);
  });
});

describe('the voice session: replies and follow-ups', () => {
  it('listens again only after the reply has been read, then takes a follow-up without the phrase', () => {
    ask();
    session.turnFinished();
    session.speaking('page', true);
    expect(log.at(-1)).toBe('mute');
    session.speaking('page', false);
    expect(session.state).toBe('follow-up');
    expect(log.at(-1)).toBe('listen:speech');
    session.heard({ text: 'and eggs', woke: false });
    expect(log.slice(-2)).toEqual(['send:and eggs', 'mute']);
  });

  it('returns to the phrase 8 seconds after a reply with no follow-up', () => {
    ask();
    replyRead();
    clock.advance(REQUEST_WINDOW_MS);
    expect(session.state).toBe('waiting');
  });

  it('starts the follow-up when a reply is not read aloud at all', () => {
    ask();
    session.turnFinished();
    clock.advance(REPLY_START_GRACE_MS);
    expect(session.state).toBe('follow-up');
  });

  it('keeps the microphone off while anything is read aloud, by either voice', () => {
    session.speaking('voice', true);
    expect(log.at(-1)).toBe('mute');
    session.speaking('page', true);
    session.speaking('voice', false);
    expect(log.at(-1)).toBe('mute');
    session.speaking('page', false);
    expect(log.at(-1)).toBe('listen:wake');
  });

  it('does not keep the microphone off for ever if the end of speaking is never heard', () => {
    session.speaking('page', true);
    clock.advance(SPEAKING_CAP_MS);
    expect(log.at(-1)).toBe('listen:wake');
  });
});

describe('the voice session: ending a conversation (D-134)', () => {
  const sends = (): string[] => log.filter((entry) => entry.startsWith('send'));

  it('ends the follow-up on a closing word and sends nothing', () => {
    for (const heard of ['Nothing, thank you.', 'No, thank you.', 'Leaving it.', "That's all.", 'Thanks!', 'Bye.']) {
      ask();
      replyRead();
      expect(session.state).toBe('follow-up');
      log.length = 0;
      session.heard({ text: heard, woke: false });
      expect(session.state, heard).toBe('waiting');
      expect(log, heard).toEqual(['drop', 'listen:wake']);
    }
    expect(sends()).toEqual([]);
  });

  it('ends the wait after the phrase alone on a closing word, and drops one said in the same breath as the phrase', () => {
    session.heard({ text: '', woke: true });
    session.heard({ text: 'Nothing, thanks.', woke: false });
    expect(session.state).toBe('waiting');
    ask('Thank you.');
    expect(session.state).toBe('waiting');
    expect(sends()).toEqual([]);
  });

  it('takes a closing word only when it is all that was said', () => {
    ask();
    replyRead();
    session.heard({ text: 'Thank you, and add eggs too', woke: false });
    expect(log.at(-2)).toBe('send:Thank you, and add eggs too');
    for (const heard of ['no', 'okay', 'nothing on Friday', 'leave it on the list', 'thanks for nothing']) expect(isClosing(heard), heard).toBe(false);
    for (const word of CLOSING_WORDS) expect(isClosing(word), word).toBe(true);
  });

  it('shares no closing word with those that answer a request, start or end dictation, or read a reply on', () => {
    for (const word of CLOSING_WORDS) {
      expect(answerOf(word), word).toBeNull();
      expect(dictateEnd(word), word).toBeNull();
      expect(isDictateStart(word), word).toBe(false);
      expect(isResume(word), word).toBe(false);
    }
  });

  it('sends nothing for a filler heard alone after a reply, as typing is written, and lets the wait run on', () => {
    for (const heard of ['Okay.', 'OK', 'Hmm.', 'Oh!']) {
      ask();
      replyRead();
      log.length = 0;
      session.heard({ text: heard, woke: false });
      session.heard({ text: heard, woke: false });
      // Nothing sent, nothing dropped, the microphone untouched.
      expect(log, heard).toEqual([]);
      expect(session.state, heard).toBe('follow-up');
      // The wait is not made longer by it either.
      clock.advance(REQUEST_WINDOW_MS);
      expect(session.state, heard).toBe('waiting');
    }
    expect(sends()).toEqual([]);
  });

  it('still takes a request said after a filler was ignored', () => {
    ask();
    replyRead();
    session.heard({ text: 'Okay.', woke: false });
    session.heard({ text: 'Okay, add eggs too', woke: false });
    expect(sends()).toEqual(['send:add buy milk', 'send:Okay, add eggs too']);
  });

  it('takes a filler as a request when it followed the wake phrase', () => {
    // In one breath with the phrase, and after the phrase alone: both were said on purpose.
    ask('Okay.');
    replyRead();
    clock.advance(REQUEST_WINDOW_MS);
    session.heard({ text: '', woke: true });
    session.heard({ text: 'Okay.', woke: false });
    expect(sends()).toEqual(['send:Okay.', 'send:Okay.']);
    for (const heard of ['okay then', 'oh no', 'yes', 'no']) expect(isFiller(heard), heard).toBe(false);
    for (const word of FILLER_WORDS) expect(isFiller(word), word).toBe(true);
  });

  it('shares no filler with those that end a conversation, answer a request, start or end dictation, or read a reply on', () => {
    for (const word of FILLER_WORDS) {
      expect(isClosing(word), word).toBe(false);
      expect(answerOf(word), word).toBeNull();
      expect(dictateEnd(word), word).toBeNull();
      expect(isDictateStart(word), word).toBe(false);
      expect(isResume(word), word).toBe(false);
    }
  });

  it('never ends a spoken confirmation or dictation on a closing word', () => {
    ask();
    session.approvalRequested({ id: 'a1', spokenAnswer: true });
    session.speaking('page', true);
    session.speaking('page', false);
    session.heard({ text: 'No, thank you.', woke: false });
    // Not on the list of answers: asked once more, as for any other sentence.
    expect(session.state).toBe('confirming');
    expect(last().again).toBe(true);
  });
});

describe('the voice session: the end of the wait for a request (D-134)', () => {
  const sends = (): string[] => log.filter((entry) => entry.startsWith('send'));

  it('sends nothing when typing runs across the end of the wait and is written as a filler', () => {
    ask();
    replyRead();
    session.hearing(true);
    clock.advance(REQUEST_WINDOW_MS);
    // Held for the stretch under way, as for a sentence.
    expect(session.state).toBe('follow-up');
    session.hearing(false);
    session.heard({ text: 'Okay.', woke: false });
    expect(session.state).toBe('follow-up');
    // The hold is not made longer: it ends when the time for that stretch's words is up.
    clock.advance(READ_GRACE_MS);
    expect(session.state).toBe('waiting');
    expect(sends()).toEqual(['send:add buy milk']);
  });

  it('drops what is still being read when the wait ends, so it is never taken as following the phrase', () => {
    ask();
    replyRead();
    log.length = 0;
    clock.advance(REQUEST_WINDOW_MS);
    // Dropped before the microphone turns to the wake phrase, as at the end of dictation.
    expect(log).toEqual(['drop', 'listen:wake']);
    session.heard({ text: '', woke: true });
    log.length = 0;
    clock.advance(REQUEST_WINDOW_MS);
    expect(log).toEqual(['drop', 'listen:wake']);
  });

  it('waits for a sentence under way when the eight seconds end, and takes it as a follow-up', () => {
    ask();
    replyRead();
    clock.advance(REQUEST_WINDOW_MS - 500);
    session.hearing(true);
    clock.advance(4000);
    expect(session.state).toBe('follow-up');
    session.hearing(false);
    clock.advance(1500);
    session.heard({ text: 'and add eggs to the list as well', woke: false });
    expect(sends()).toEqual(['send:add buy milk', 'send:and add eggs to the list as well']);
    expect(afterWakes).toEqual([true, false]);
  });

  it('waits for words that are still being read when the eight seconds end', () => {
    session.heard({ text: '', woke: true });
    session.hearing(true);
    clock.advance(REQUEST_WINDOW_MS - 1000);
    session.hearing(false);
    clock.advance(1000);
    expect(session.state).toBe('request');
    clock.advance(READ_GRACE_MS - 1001);
    session.heard({ text: 'what is on today', woke: false });
    expect(sends()).toEqual(['send:what is on today']);
  });

  it('goes back to the phrase when the sentence waited for brings no words', () => {
    ask();
    replyRead();
    clock.advance(REQUEST_WINDOW_MS - 500);
    session.hearing(true);
    clock.advance(1000);
    session.hearing(false);
    clock.advance(READ_GRACE_MS - 1);
    expect(session.state).toBe('follow-up');
    log.length = 0;
    clock.advance(1);
    expect(log).toEqual(['drop', 'listen:wake']);
  });

  it('waits once only: sound that goes on, or starts again, does not hold the wait open', () => {
    ask();
    replyRead();
    session.hearing(true);
    clock.advance(REQUEST_WINDOW_MS + HOLD_CAP_MS - 1);
    expect(session.state).toBe('follow-up');
    clock.advance(1);
    expect(session.state).toBe('waiting');

    ask();
    replyRead();
    session.hearing(true);
    clock.advance(REQUEST_WINDOW_MS);
    session.hearing(false);
    // A second stretch begins before the first has been read: it is not waited for.
    session.hearing(true);
    clock.advance(READ_GRACE_MS);
    expect(session.state).toBe('waiting');
  });

  it('does not lengthen the wait for a second stretch that ends while the first is still being read', () => {
    ask();
    replyRead();
    session.hearing(true);
    clock.advance(REQUEST_WINDOW_MS);
    session.hearing(false);
    clock.advance(READ_GRACE_MS - 1000);
    session.hearing(true);
    session.hearing(false);
    clock.advance(999);
    expect(session.state).toBe('follow-up');
    clock.advance(1);
    expect(session.state).toBe('waiting');
  });

  it('does not let speech heard at other times move anything', () => {
    session.hearing(true);
    session.hearing(false);
    clock.advance(READ_GRACE_MS + HOLD_CAP_MS);
    expect(log).toEqual(['listen:wake']);
    expect(session.state).toBe('waiting');
  });
});

describe('the voice session: spoken confirmation', () => {
  const confirm = (): void => {
    ask();
    session.approvalRequested({ id: 'request-1', spokenAnswer: true });
  };
  /** The chat reads the request out. */
  const readOut = (): void => {
    session.speaking('page', true);
    session.speaking('page', false);
  };

  /** The chat reads a request out in full, and says so as its last word ends. */
  const readFull = (id: string): void => {
    session.speaking('page', true);
    session.readOut(id);
    session.speaking('page', false);
  };
  const full = (): void => {
    ask();
    session.approvalRequested({ id: 'request-4', spokenAnswer: false, spokenApproval: true });
  };
  const resolved = (): string[] => log.filter((entry) => entry.startsWith('resolve'));

  it('listens for the answer only once the request has been read out', () => {
    confirm();
    expect(last()).toEqual({ state: 'confirming', approvalId: 'request-1', again: false });
    expect(log.at(-1)).toBe('mute');
    readOut();
    expect(log.at(-1)).toBe('listen:speech');
  });

  it('never has an answer read a second time: a yes is written only when it was heard', () => {
    confirm();
    readOut();
    expect(log.at(-1)).toBe('listen:speech');
    expect(shortWords.at(-1)).toBe(true);
    expect(saveAgains.every((again) => !again)).toBe(true);
  });

  it('passes a yes to the core, and the reply follows', () => {
    confirm();
    readOut();
    session.heard({ text: 'Yes.', woke: false });
    expect(log.slice(-2)).toEqual(['resolve:request-1:approve', 'mute']);
    expect(session.state).toBe('replying');
  });

  it('passes a no to the core', () => {
    confirm();
    readOut();
    session.heard({ text: 'No', woke: false });
    expect(log).toContain('resolve:request-1:deny');
  });

  it('asks once more after a stray sentence, and takes a second one as no', () => {
    confirm();
    readOut();
    session.heard({ text: 'I think so, maybe', woke: false });
    expect(last()).toMatchObject({ state: 'confirming', again: true });
    expect(log.at(-1)).toBe('mute');
    readOut();
    session.heard({ text: 'Sure, go ahead', woke: false });
    expect(log).toContain('resolve:request-1:deny');
    expect(log).not.toContain('resolve:request-1:approve');
  });

  it('takes silence as no', () => {
    confirm();
    readOut();
    clock.advance(ANSWER_WINDOW_MS);
    expect(log).toContain('resolve:request-1:deny');
  });

  it('listens for the answer even if the chat never reads the request out', () => {
    confirm();
    clock.advance(READ_BACK_CAP_MS);
    expect(log.at(-1)).toBe('listen:speech');
  });

  it('ignores what is heard while the request is still being read out', () => {
    confirm();
    session.heard({ text: 'yes', woke: false });
    expect(log.filter((entry) => entry.startsWith('resolve'))).toEqual([]);
  });

  it('never answers a request that needs a click, and listens to nothing while it waits', () => {
    ask();
    session.approvalRequested({ id: 'request-2', spokenAnswer: false });
    expect(last()).toEqual({ state: 'needs-click', approvalId: 'request-2', again: false });
    readOut();
    session.heard({ text: 'yes', woke: false });
    session.heard({ text: 'yes', woke: true });
    expect(log.filter((entry) => entry.startsWith('resolve'))).toEqual([]);
    expect(log.at(-1)).toBe('mute');
  });

  it('goes on saying a request needs a click until it is answered, not that it is listening', () => {
    ask();
    session.approvalRequested({ id: 'request-2', spokenAnswer: false });
    readOut();
    expect(session.state).toBe('needs-click');
    expect(last()).toEqual({ state: 'needs-click', approvalId: 'request-2', again: false });
    // Another request's answer changes nothing.
    session.approvalResolved('request-9');
    expect(session.state).toBe('needs-click');
    session.approvalResolved('request-2');
    expect(last()).toEqual({ state: 'replying', approvalId: null, again: false });
  });

  it('goes on saying so when the chat never reads the sentence out', () => {
    ask();
    session.approvalRequested({ id: 'request-2', spokenAnswer: false });
    clock.advance(READ_BACK_CAP_MS);
    expect(last()).toEqual({ state: 'needs-click', approvalId: 'request-2', again: false });
    expect(log.filter((entry) => entry.startsWith('listen')).at(-1)).toBe('listen:wake');
  });

  it('stops saying a request needs a click when its turn ends', () => {
    ask();
    session.approvalRequested({ id: 'request-2', spokenAnswer: false });
    readOut();
    replyRead();
    expect(session.state).not.toBe('needs-click');
    expect(last().approvalId).toBeNull();
  });

  it('takes a request marked to be read out in full as one a spoken yes may answer (D-137)', () => {
    ask();
    session.approvalRequested({ id: 'request-4', spokenAnswer: false, spokenApproval: true });
    expect(last()).toEqual({ state: 'confirming', approvalId: 'request-4', again: false });
    expect(log.at(-1)).toBe('mute');
    readFull('request-4');
    expect(log.at(-1)).toBe('listen:speech');
    session.heard({ text: 'Yes.', woke: false });
    expect(log).toContain('resolve:request-4:approve');
  });

  it('takes silence after a request read out in full as no', () => {
    ask();
    session.approvalRequested({ id: 'request-4', spokenAnswer: false, spokenApproval: true });
    readFull('request-4');
    clock.advance(ANSWER_WINDOW_MS);
    expect(log).toContain('resolve:request-4:deny');
    expect(log).not.toContain('resolve:request-4:approve');
  });

  it('never cuts a long read-out short: the answer is listened for only once it has all been read', () => {
    ask();
    session.approvalRequested({ id: 'request-4', spokenAnswer: false, spokenApproval: true });
    session.speaking('page', true);
    clock.advance(READ_BACK_CAP_MS + 30_000);
    expect(log.at(-1)).toBe('mute');
    session.heard({ text: 'yes', woke: false });
    expect(log.filter((entry) => entry.startsWith('resolve'))).toEqual([]);
    session.readOut('request-4');
    session.speaking('page', false);
    expect(log.at(-1)).toBe('listen:speech');
    clock.advance(ANSWER_WINDOW_MS - 1);
    expect(log.filter((entry) => entry.startsWith('resolve'))).toEqual([]);
    clock.advance(1);
    expect(log).toContain('resolve:request-4:deny');
  });

  it('leaves a read-out that outlasts the longest reading to a click, and never opens the microphone on it', () => {
    ask();
    session.approvalRequested({ id: 'request-4', spokenAnswer: false, spokenApproval: true });
    session.speaking('page', true);
    clock.advance(SPEAKING_CAP_MS);
    expect(last()).toEqual({ state: 'needs-click', approvalId: 'request-4', again: false });
    expect(log.filter((entry) => entry.startsWith('listen')).at(-1)).toBe('listen:wake');
    session.heard({ text: 'yes', woke: false });
    clock.advance(ANSWER_WINDOW_MS);
    expect(log.filter((entry) => entry.startsWith('resolve'))).toEqual([]);
  });

  it('never listens for a yes to a request it has not known to be read out, however the speaking was lost track of', () => {
    ask();
    // A reply read for longer than the cap: the session stops waiting, the chat reads on.
    session.speaking('page', true);
    clock.advance(SPEAKING_CAP_MS);
    session.approvalRequested({ id: 'request-4', spokenAnswer: false, spokenApproval: true });
    expect(session.state).toBe('confirming');
    clock.advance(READ_BACK_CAP_MS);
    expect(last()).toEqual({ state: 'needs-click', approvalId: 'request-4', again: false });
    expect(log.filter((entry) => entry.startsWith('listen')).at(-1)).toBe('listen:wake');
    session.heard({ text: 'yes', woke: false });
    expect(log.filter((entry) => entry.startsWith('resolve'))).toEqual([]);
  });

  it('leaves a request read out in full to a click when the chat never reads it', () => {
    ask();
    session.approvalRequested({ id: 'request-4', spokenAnswer: false, spokenApproval: true });
    clock.advance(READ_BACK_CAP_MS);
    expect(last()).toEqual({ state: 'needs-click', approvalId: 'request-4', again: false });
    session.heard({ text: 'yes', woke: false });
    expect(log.filter((entry) => entry.startsWith('resolve'))).toEqual([]);
  });

  it('takes no answer while anything is read after the request, and leaves it to a click if that never ends', () => {
    ask();
    session.speaking('page', true);
    session.approvalRequested({ id: 'request-4', spokenAnswer: false, spokenApproval: true });
    // The reply's reading ends just as the request arrives; the read-out starts after it.
    session.speaking('page', false);
    session.speaking('page', true);
    expect(log.at(-1)).toBe('mute');
    session.heard({ text: 'yes', woke: false });
    expect(log.filter((entry) => entry.startsWith('resolve'))).toEqual([]);
    clock.advance(SPEAKING_CAP_MS);
    expect(last()).toEqual({ state: 'needs-click', approvalId: 'request-4', again: false });
    session.heard({ text: 'yes', woke: false });
    expect(log.filter((entry) => entry.startsWith('resolve'))).toEqual([]);
  });

  it('leaves a request being read out, or waiting for its yes, to a click once approve by voice is switched off', () => {
    ask();
    session.approvalRequested({ id: 'request-4', spokenAnswer: false, spokenApproval: true });
    readFull('request-4');
    expect(log.at(-1)).toBe('listen:speech');
    session.clickOnly();
    expect(last()).toEqual({ state: 'needs-click', approvalId: 'request-4', again: false });
    session.heard({ text: 'yes', woke: false });
    expect(log.filter((entry) => entry.startsWith('resolve'))).toEqual([]);
    // A small confirmation is not this switch's business.
    session.approvalResolved('request-4');
    replyRead();
    confirm();
    session.clickOnly();
    expect(session.state).toBe('confirming');
  });

  it('never takes the end of some other reading for the end of a read-out', () => {
    full();
    // The reply's last words, read before the request: their end is not the read-out's.
    session.speaking('page', true);
    session.speaking('page', false);
    expect(log.at(-1)).toBe('mute');
    session.heard({ text: 'yes', woke: false });
    expect(resolved()).toEqual([]);
    // Left unread after that, it waits for a click.
    clock.advance(READ_BACK_CAP_MS);
    expect(last()).toEqual({ state: 'needs-click', approvalId: 'request-4', again: false });
    session.heard({ text: 'yes', woke: false });
    expect(resolved()).toEqual([]);
  });

  it.each([
    ['sounds after the request arrives', false],
    ['is already sounding when the request arrives', true],
  ])('leaves a request read out in full to a click when a reminder %s', (_label, first) => {
    ask();
    if (first) session.speaking('alert', true);
    session.approvalRequested({ id: 'request-4', spokenAnswer: false, spokenApproval: true });
    if (!first) session.speaking('alert', true);
    expect(last()).toEqual({ state: 'needs-click', approvalId: 'request-4', again: false });
    // Whatever the chat says it read meanwhile: the reminder's words were in among the request's.
    session.speaking('voice', true);
    session.readOut('request-4');
    session.speaking('voice', false);
    session.speaking('alert', false);
    expect(log.filter((entry) => entry.startsWith('listen')).at(-1)).toBe('listen:wake');
    session.heard({ text: 'yes', woke: false });
    clock.advance(READ_BACK_CAP_MS);
    session.heard({ text: 'yes', woke: false });
    expect(resolved()).toEqual([]);
  });

  it('leaves it to a click when a reminder sounds between the read-out and the answer', () => {
    full();
    readFull('request-4');
    expect(log.at(-1)).toBe('listen:speech');
    session.speaking('alert', true);
    expect(last()).toEqual({ state: 'needs-click', approvalId: 'request-4', again: false });
    session.speaking('alert', false);
    session.heard({ text: 'yes', woke: false });
    expect(resolved()).toEqual([]);
  });

  it('never takes a reminder for a read-out once the speaking was lost track of', () => {
    ask();
    session.speaking('page', true);
    clock.advance(SPEAKING_CAP_MS);
    session.approvalRequested({ id: 'request-4', spokenAnswer: false, spokenApproval: true });
    session.speaking('alert', true);
    session.speaking('alert', false);
    expect(log.filter((entry) => entry.startsWith('listen')).at(-1)).toBe('listen:wake');
    session.heard({ text: 'yes', woke: false });
    expect(resolved()).toEqual([]);
  });

  it('leaves a read-out that was cut short to a click', () => {
    full();
    // Reading started and stopped, but the chat never said the last word was read.
    session.speaking('voice', true);
    session.speaking('voice', false);
    session.heard({ text: 'yes', woke: false });
    clock.advance(READ_BACK_CAP_MS);
    expect(last()).toEqual({ state: 'needs-click', approvalId: 'request-4', again: false });
    session.heard({ text: 'yes', woke: false });
    expect(resolved()).toEqual([]);
  });

  it('waits for silence after the read-out, and takes the chat\'s word only for the request being confirmed', () => {
    full();
    session.speaking('page', true);
    session.readOut('request-9');
    session.speaking('page', false);
    expect(log.at(-1)).toBe('mute');
    session.speaking('page', true);
    session.readOut('request-4');
    // Read, but something is still sounding: not yet.
    expect(log.at(-1)).toBe('mute');
    session.speaking('page', false);
    expect(log.at(-1)).toBe('listen:speech');
  });

  it('reads the second asking to its end as well before it listens again', () => {
    full();
    readFull('request-4');
    session.heard({ text: 'I think so, maybe', woke: false });
    expect(last()).toMatchObject({ state: 'confirming', again: true });
    // The first read-out's word does not carry over.
    session.speaking('page', true);
    session.speaking('page', false);
    expect(log.at(-1)).toBe('mute');
    readFull('request-4');
    expect(log.at(-1)).toBe('listen:speech');
    session.heard({ text: 'Yes', woke: false });
    expect(resolved()).toEqual(['resolve:request-4:approve']);
  });

  it('says nothing was read for a request that is not being confirmed', () => {
    session.readOut('request-4');
    ask();
    session.readOut('request-4');
    session.approvalRequested({ id: 'request-2', spokenAnswer: false });
    session.readOut('request-2');
    expect(session.state).toBe('needs-click');
    expect(resolved()).toEqual([]);
  });

  it('counts the time for an answer only while the microphone is on', () => {
    confirm();
    readOut();
    clock.advance(ANSWER_WINDOW_MS - 1_000);
    // Something else is read aloud: nothing can be heard, so no time is used.
    session.speaking('page', true);
    expect(log.at(-1)).toBe('mute');
    clock.advance(ANSWER_WINDOW_MS * 2);
    expect(log.filter((entry) => entry.startsWith('resolve'))).toEqual([]);
    session.speaking('page', false);
    expect(log.at(-1)).toBe('listen:speech');
    clock.advance(ANSWER_WINDOW_MS - 1);
    expect(log.filter((entry) => entry.startsWith('resolve'))).toEqual([]);
    clock.advance(1);
    expect(log).toContain('resolve:request-1:deny');
  });

  it('treats a request marked to be read out in full as needing a click in a language without confirmation words', () => {
    session.disable();
    session.enable({ english: false });
    ask();
    session.approvalRequested({ id: 'request-5', spokenAnswer: false, spokenApproval: true });
    expect(session.state).toBe('needs-click');
  });

  it('treats a spoken confirmation as needing a click in a language without confirmation words', () => {
    session.disable();
    session.enable({ english: false });
    ask();
    session.approvalRequested({ id: 'request-3', spokenAnswer: true });
    expect(session.state).toBe('needs-click');
  });

  it('stops confirming when the request is answered with a click', () => {
    confirm();
    session.approvalResolved('request-1');
    expect(session.state).toBe('replying');
    readOut();
    session.heard({ text: 'yes', woke: false });
    expect(log.filter((entry) => entry.startsWith('resolve'))).toEqual([]);
  });

  it('is not the session\'s business when a typed message asks for approval', () => {
    session.approvalRequested({ id: 'typed', spokenAnswer: false });
    expect(session.state).toBe('waiting');
  });

  it('accepts only the fixed words as an answer', () => {
    for (const yes of ['yes', 'Yes.', 'Yes, please.', 'confirm', 'Confirmed!']) expect(answerOf(yes), yes).toBe('approve');
    for (const no of ['no', 'No.', 'cancel', 'Stop.']) expect(answerOf(no), no).toBe('deny');
    for (const neither of ['yeah', 'sure', 'yes no', 'yes, and delete the others', 'okay', '', 'not yes']) {
      expect(answerOf(neither), neither).toBeNull();
    }
  });
});

describe('the voice session: pause, switching off and memory', () => {
  it('stops at once on pause and waits again after', () => {
    ask();
    session.setPaused(true);
    expect(session.state).toBe('off');
    session.heard({ text: '', woke: true });
    expect(log.filter((entry) => entry === 'beep')).toEqual([]);
    session.setPaused(false);
    expect(session.state).toBe('waiting');
    expect(log.at(-1)).toBe('listen:wake');
  });

  it('does not answer a confirmation that was waiting when paused', () => {
    ask();
    session.approvalRequested({ id: 'request-1', spokenAnswer: true });
    session.setPaused(true);
    clock.advance(READ_BACK_CAP_MS + ANSWER_WINDOW_MS);
    expect(log.filter((entry) => entry.startsWith('resolve'))).toEqual([]);
  });

  it('lets the microphone and the models go when switched off', () => {
    session.disable();
    expect(log.slice(-2)).toEqual(['mute', 'release']);
    expect(last().state).toBe('off');
    session.heard({ text: 'add milk', woke: true });
    expect(log.filter((entry) => entry.startsWith('send'))).toEqual([]);
  });

  it('lets the speech model go after 10 minutes without a request, and listens on', () => {
    ask();
    replyRead();
    clock.advance(REQUEST_WINDOW_MS);
    log.length = 0;
    clock.advance(RELEASE_AFTER_MS);
    expect(log).toEqual(['release', 'listen:wake']);
  });

  it('does not reopen the listening window when the speech model was never used', () => {
    log.length = 0;
    clock.advance(RELEASE_AFTER_MS * 2);
    expect(log).toEqual([]);
  });
});

describe('the voice session: a due reminder', () => {
  it('keeps the microphone off from the chime until a reminder has been read', () => {
    log.length = 0;
    session.speaking('alert', true);
    expect(log).toEqual(['mute']);
    session.speaking('alert', false);
    expect(log).toEqual(['mute', 'listen:wake']);
    expect(session.state).toBe('waiting');
  });

  it('says a reminder may sound only while it waits for the phrase and nothing is being read', () => {
    expect(session.quiet).toBe(true);
    session.speaking('page', true);
    expect(session.quiet).toBe(false);
    session.speaking('page', false);
    session.heard({ text: '', woke: true });
    expect(session.quiet).toBe(false);
    clock.advance(REQUEST_WINDOW_MS);
    expect(session.quiet).toBe(true);
    ask();
    expect(session.quiet).toBe(false);
  });

  it('holds a reminder back while a spoken confirmation is waiting', () => {
    ask();
    session.approvalRequested({ id: 'a1', spokenAnswer: true });
    expect(session.state).toBe('confirming');
    expect(session.quiet).toBe(false);
    session.approvalRequested({ id: 'a2', spokenAnswer: false });
    expect(session.quiet).toBe(false);
  });

  it('lets a reminder sound when always listening is off or paused, unless something is being read', () => {
    session.setPaused(true);
    expect(session.quiet).toBe(true);
    session.disable();
    expect(session.quiet).toBe(true);
    session.speaking('voice', true);
    expect(session.quiet).toBe(false);
  });

  it('keeps the microphone off for a reminder that starts late in a long reply', () => {
    ask();
    session.turnFinished();
    session.speaking('page', true);
    clock.advance(SPEAKING_CAP_MS - 10_000);
    session.speaking('alert', true);
    log.length = 0;
    // The reply's own cap would have ended here, with the reminder still sounding.
    clock.advance(30_000);
    expect(log).toEqual([]);
    expect(session.state).toBe('replying');
  });

  it('never answers a confirmation because a reminder sounded', () => {
    ask();
    session.approvalRequested({ id: 'a1', spokenAnswer: true });
    session.speaking('alert', true);
    session.heard({ text: 'yes', woke: false });
    session.speaking('alert', false);
    expect(log.filter((entry) => entry.startsWith('resolve'))).toEqual([]);
  });
});

describe('the voice session: interrupting a reply (D-124)', () => {
  /** A stop word, as the listening module passes it on: no text with it. */
  const stopWord = (): void => session.heard({ text: '', woke: false, stop: true });
  beforeEach(() => {
    // The setting is on and the natural voice reads.
    session.enable({ english: true, interruptible: true });
  });

  it('hears stop words only while a reply is under way, before it is read and while it is', () => {
    ask();
    expect(log.at(-1)).toBe('listen:interrupt');
    session.speaking('voice', true);
    session.speaking('page', true);
    expect(log.at(-1)).toBe('listen:interrupt');
    expect(log).not.toContain('mute');
  });

  it('stops the reply on a stop word, then takes what is said next without the phrase', () => {
    ask();
    session.speaking('voice', true);
    stopWord();
    // Off until the voice has really stopped, so its last sound is not taken as your words.
    expect(log.slice(-3)).toEqual(['interrupt', 'beep', 'mute']);
    expect(session.state).toBe('follow-up');
    // The voice has gone quiet: now, and only now, words are heard.
    session.speaking('voice', false);
    expect(log.at(-1)).toBe('listen:speech');
    session.heard({ text: 'make it Tuesday', woke: false });
    expect(log.slice(-2)).toEqual(['send:make it Tuesday', 'listen:interrupt']);
  });

  it('takes nothing heard during a reply as a request or an answer', () => {
    ask();
    session.speaking('voice', true);
    session.heard({ text: 'delete everything', woke: false });
    session.heard({ text: 'yes', woke: false });
    session.heard({ text: 'add eggs', woke: true });
    expect(log.filter((entry) => entry.startsWith('send'))).toEqual(['send:add buy milk']);
    expect(log.filter((entry) => entry.startsWith('resolve'))).toEqual([]);
    expect(session.state).toBe('replying');
  });

  it('keeps the microphone off while a confirmation is read out, and a stop word does not answer it', () => {
    ask();
    session.approvalRequested({ id: 'a1', spokenAnswer: true });
    expect(log.at(-1)).toBe('mute');
    session.speaking('page', true);
    stopWord();
    expect(log).not.toContain('interrupt');
    expect(log.filter((entry) => entry.startsWith('resolve'))).toEqual([]);
    expect(session.state).toBe('confirming');
  });

  it('keeps the microphone off for a request that needs a click', () => {
    ask();
    session.approvalRequested({ id: 'a1', spokenAnswer: false });
    expect(log.at(-1)).toBe('mute');
    stopWord();
    expect(log).not.toContain('interrupt');
  });

  it('keeps the microphone off while a reminder sounds during a reply', () => {
    ask();
    session.speaking('alert', true);
    expect(log.at(-1)).toBe('mute');
    session.speaking('alert', false);
    expect(log.at(-1)).toBe('listen:interrupt');
  });

  it('ignores a stop word outside a reply, when paused, and when replies cannot be stopped by voice', () => {
    stopWord();
    ask();
    session.setPaused(true);
    stopWord();
    session.setPaused(false);
    session.enable({ english: true, interruptible: false });
    ask();
    expect(log.at(-1)).toBe('mute');
    stopWord();
    expect(log).not.toContain('interrupt');
  });
});

describe('the voice session: reading a stopped reply on (D-125)', () => {
  const stopWord = (): void => session.heard({ text: '', woke: false, stop: true });
  /** A reply is being read by the natural voice and is stopped by a stop word. */
  const stopAReply = (): void => {
    ask();
    session.speaking('voice', true);
    stopWord();
    session.speaking('voice', false);
  };
  beforeEach(() => {
    session.enable({ english: true, interruptible: true });
  });

  it('reads on at each fixed word, sends nothing, and hears stop words again', () => {
    for (const word of RESUME_WORDS) {
      log.length = 0;
      stopAReply();
      session.heard({ text: `${word[0]!.toUpperCase()}${word.slice(1)}.`, woke: false });
      expect(log.filter((entry) => entry.startsWith('send:')), word).toEqual(['send:add buy milk']);
      expect(log.slice(-2), word).toEqual(['resume', 'listen:interrupt']);
      expect(last().state).toBe('replying');
      // And it can be stopped a second time.
      session.speaking('voice', true);
      stopWord();
      expect(log.slice(-3)).toEqual(['interrupt', 'beep', 'mute']);
      session.speaking('voice', false);
      session.turnFinished();
      clock.advance(REQUEST_WINDOW_MS + 1);
    }
  });

  it('takes a resume word as an ordinary request when no reply was stopped', () => {
    ask();
    session.turnFinished();
    clock.advance(REPLY_START_GRACE_MS + 1);
    expect(last().state).toBe('follow-up');
    session.heard({ text: 'Continue.', woke: false });
    expect(log).not.toContain('resume');
    expect(log.at(-2)).toBe('send:Continue.');
  });

  it('takes anything else after a stop as a new request, and the stopped reply is then gone', () => {
    stopAReply();
    session.heard({ text: 'What about Friday?', woke: false });
    expect(log).toContain('send:What about Friday?');
    session.turnFinished();
    session.turnFinished();
    clock.advance(REPLY_START_GRACE_MS + 1);
    session.heard({ text: 'continue', woke: false });
    expect(log).not.toContain('resume');
    expect(log).toContain('send:continue');
  });

  it('does not take the end of the stopped turn for the end of the new request', () => {
    stopAReply();
    session.heard({ text: 'What about Friday?', woke: false });
    // The stopped turn is ended to make way; the new one is still under way.
    session.turnFinished();
    clock.advance(REPLY_START_GRACE_MS + 1);
    expect(last().state).toBe('replying');
    session.turnFinished();
    clock.advance(REPLY_START_GRACE_MS + 1);
    expect(last().state).toBe('follow-up');
  });

  it('reads on after the phrase too, once the wait for what comes next has passed', () => {
    stopAReply();
    clock.advance(REQUEST_WINDOW_MS + 1);
    expect(last().state).toBe('waiting');
    // Without the phrase nothing is heard at all.
    session.heard({ text: 'continue', woke: false });
    expect(log).not.toContain('resume');
    session.heard({ text: 'continue', woke: true });
    expect(log).toContain('resume');
    expect(last().state).toBe('replying');
  });

  it('goes back to listening once a reply that had already ended has been read on', () => {
    ask();
    session.speaking('voice', true);
    session.turnFinished();
    stopWord();
    session.speaking('voice', false);
    session.heard({ text: 'go on', woke: false });
    expect(last().state).toBe('replying');
    session.speaking('voice', true);
    session.speaking('voice', false);
    expect(last().state).toBe('follow-up');
    expect(log.at(-1)).toBe('listen:speech');
  });

  it('waits for the turn when a reply still being written is read on', () => {
    stopAReply();
    session.heard({ text: 'go on', woke: false });
    session.speaking('voice', true);
    session.speaking('voice', false);
    // The turn has not ended: more of the reply may come.
    expect(last().state).toBe('replying');
    session.turnFinished();
    clock.advance(REPLY_START_GRACE_MS + 1);
    expect(last().state).toBe('follow-up');
  });

  it('knows the turn ended while it was listening after the stop', () => {
    stopAReply();
    session.turnFinished();
    session.heard({ text: 'continue', woke: false });
    // Nothing is read: after a moment it listens again instead of waiting for a turn that is over.
    clock.advance(REPLY_START_GRACE_MS + 1);
    expect(last().state).toBe('follow-up');
  });

  it('recovers after a request that never became a turn', () => {
    ask();
    // No turn ever ends: the chat could not send it.
    clock.advance(REPLY_CAP_MS + 1);
    expect(last().state).toBe('waiting');
    ask('add tea');
    session.turnFinished();
    clock.advance(REPLY_START_GRACE_MS + 1);
    expect(last().state).toBe('follow-up');
  });

  it('counts the time a voice may speak from when it starts, not from each sentence it finishes', () => {
    ask();
    session.speaking('voice', true);
    clock.advance(SPEAKING_CAP_MS - 1000);
    // The voice says again that it is speaking, as it does after every sentence.
    session.speaking('voice', true);
    session.turnFinished();
    clock.advance(1001);
    expect(last().state).toBe('follow-up');
  });

  it('forgets the stopped reply when paused, and has no resume words in another language', () => {
    stopAReply();
    session.setPaused(true);
    session.setPaused(false);
    session.heard({ text: 'continue', woke: true });
    expect(log).not.toContain('resume');

    session.disable();
    session.enable({ english: false, interruptible: true });
    log.length = 0;
    stopAReply();
    session.heard({ text: 'continue', woke: false });
    expect(log).not.toContain('resume');
    expect(log).toContain('send:continue');
  });

  it('has no resume word that could answer a confirmation, and matches only the whole of what was said', () => {
    for (const word of RESUME_WORDS) expect(answerOf(word), word).toBeNull();
    for (const said of ['Continue.', 'GO ON', ' keep going! ']) expect(isResume(said), said).toBe(true);
    for (const said of ['continue with the list', 'go on then', 'yes', 'okay', 'go ahead', '']) {
      expect(isResume(said), said).toBe(false);
    }
  });
});

describe('the voice session: dictating into a note (D-130)', () => {
  /** The phrase alone, then the fixed word. */
  const startDictating = (): void => {
    session.heard({ text: '', woke: true });
    session.heard({ text: 'Dictate.', woke: false });
  };

  it('starts on the fixed word after the phrase, and sends nothing to the chat', () => {
    session.heard({ text: 'Start dictating', woke: true });
    expect(log).toEqual(['listen:wake', 'beep', 'dictation:started', 'listen:speech']);
    expect(session.state).toBe('dictating');
    expect(log.filter((entry) => entry.startsWith('send') || entry === 'chat')).toEqual([]);
  });

  it('starts on the fixed word in the 8 seconds after a reply, without the phrase', () => {
    ask();
    replyRead();
    expect(session.state).toBe('follow-up');
    session.heard({ text: 'dictate', woke: false });
    expect(session.state).toBe('dictating');
  });

  it('does not start on talk that merely has the word in it: that is a request like any other', () => {
    ask('dictate a letter to my landlord');
    expect(session.state).toBe('replying');
    expect(log).toContain('send:dictate a letter to my landlord');
    expect(log).not.toContain('dictation:started');
  });

  it('passes every stretch to the note and never to the chat, for as long as you keep talking', () => {
    startDictating();
    log.length = 0;
    for (let index = 0; index < 5; index += 1) {
      clock.advance(REQUEST_WINDOW_MS * 2);
      session.heard({ text: `line ${index}`, woke: false });
    }
    expect(log).toEqual(['dictate:line 0', 'dictate:line 1', 'dictate:line 2', 'dictate:line 3', 'dictate:line 4']);
    expect(session.state).toBe('dictating');
  });

  it('treats a heard yes, a stop word or a request as words for the note, never as an answer or a request', () => {
    startDictating();
    log.length = 0;
    session.heard({ text: 'yes', woke: false });
    session.heard({ text: 'confirm', woke: false });
    session.heard({ text: 'delete all my todos', woke: false });
    session.heard({ text: '', woke: false, stop: true });
    expect(log).toEqual(['dictate:yes', 'dictate:confirm', 'dictate:delete all my todos']);
  });

  it('ends on a save word, telling the note to save, drops what is still being read, and waits for the phrase again', () => {
    startDictating();
    session.heard({ text: 'milk and eggs', woke: false });
    log.length = 0;
    session.heard({ text: 'Save it.', woke: false });
    expect(log).toEqual(['dictation:save', 'drop', 'beep', 'listen:wake']);
    expect(session.state).toBe('waiting');
  });

  it('saves on a save word the speech model wrote as "safe", when it is all that was said', () => {
    startDictating();
    log.length = 0;
    session.heard({ text: 'a safe place for the keys', woke: false });
    expect(log).toEqual(['dictate:a safe place for the keys']);
    session.heard({ text: 'Safe.', woke: false });
    expect(log.slice(1)).toEqual(['dictation:save', 'drop', 'beep', 'listen:wake']);
  });

  it('keeps short words while a fixed word said alone is waited for, and at no other time', () => {
    // The phrase alone, then words: a request, where a cough must not become one.
    session.heard({ text: '', woke: true });
    expect(shortWords).toEqual([false, false]);
    session.heard({ text: 'Dictate.', woke: false });
    expect(log.at(-1)).toBe('listen:speech');
    expect(shortWords.at(-1)).toBe(true);
    session.heard({ text: 'save', woke: false });
    expect(log.at(-1)).toBe('listen:wake');
    expect(shortWords.at(-1)).toBe(false);
  });

  it('has a lone save read a second time only while dictating', () => {
    session.heard({ text: '', woke: true });
    session.heard({ text: 'Dictate.', woke: false });
    expect(log.at(-1)).toBe('listen:speech');
    // Waking and waiting for a request never ask for it; dictating does.
    expect(saveAgains).toEqual([false, false, true]);
    session.heard({ text: 'save', woke: false });
    expect(log.at(-1)).toBe('listen:wake');
    expect(saveAgains.at(-1)).toBe(false);
  });

  it('ends on a discard word, telling the note to drop its draft', () => {
    startDictating();
    log.length = 0;
    session.heard({ text: 'Never mind', woke: false });
    expect(log).toEqual(['dictation:discard', 'drop', 'beep', 'listen:wake']);
  });

  it('takes an end word only when it is all that was said', () => {
    startDictating();
    log.length = 0;
    session.heard({ text: 'save the receipts', woke: false });
    session.heard({ text: 'cancel the milk order', woke: false });
    expect(log).toEqual(['dictate:save the receipts', 'dictate:cancel the milk order']);
  });

  it('stops after a minute of quiet without saving, and counts the minute from the last words', () => {
    startDictating();
    clock.advance(DICTATION_QUIET_MS - 1);
    session.heard({ text: 'milk', woke: false });
    clock.advance(DICTATION_QUIET_MS - 1);
    expect(session.state).toBe('dictating');
    log.length = 0;
    clock.advance(1);
    expect(log).toEqual(['dictation:stopped', 'drop', 'beep', 'listen:wake']);
    expect(session.state).toBe('waiting');
  });

  it('stops without saving when paused, switched off, or a request needs you', () => {
    startDictating();
    session.setPaused(true);
    expect(log.filter((entry) => entry.startsWith('dictation:'))).toEqual(['dictation:started', 'dictation:stopped']);
    // What was still being read is dropped, so resuming at once cannot send it as a request.
    expect(log.slice(log.indexOf('dictation:stopped'))).toEqual(['dictation:stopped', 'drop', 'mute']);
    session.setPaused(false);
    session.heard({ text: 'milk', woke: false });
    expect(log.filter((entry) => entry.startsWith('dictate:'))).toEqual([]);

    startDictating();
    session.approvalRequested({ id: 'a1', spokenAnswer: true });
    expect(session.state).toBe('waiting');
    expect(log.at(-4)).toBe('dictation:stopped');

    startDictating();
    session.disable();
    expect(log.filter((entry) => entry === 'dictation:stopped')).toHaveLength(3);
  });

  it('starts from the note\'s button only at rest, and its button ends it without saving', () => {
    expect(session.dictate()).toBe(true);
    expect(session.state).toBe('dictating');
    session.endDictation();
    expect(log.slice(-4)).toEqual(['dictation:stopped', 'drop', 'beep', 'listen:wake']);

    ask();
    expect(session.dictate()).toBe(false);
    session.approvalRequested({ id: 'a1', spokenAnswer: true });
    expect(session.dictate()).toBe(false);
    session.approvalResolved('a1');
    replyRead();
    session.speaking('page', true);
    expect(session.dictate()).toBe(false);
    session.speaking('page', false);
    session.setPaused(true);
    expect(session.dictate()).toBe(false);
  });

  it('keeps the microphone off while a reminder sounds, and goes on dictating after it', () => {
    startDictating();
    expect(session.quiet).toBe(true);
    log.length = 0;
    session.speaking('alert', true);
    expect(log).toEqual(['mute']);
    session.speaking('alert', false);
    expect(log).toEqual(['mute', 'listen:speech']);
    expect(session.state).toBe('dictating');
  });

  it('has no spoken start or end in another language: the buttons do both', () => {
    session.disable();
    session.enable({ english: false });
    session.heard({ text: 'dictate', woke: true });
    expect(session.state).toBe('replying');
    session.turnFinished();
    clock.advance(REPLY_START_GRACE_MS + REQUEST_WINDOW_MS);
    expect(session.dictate()).toBe(true);
    // The save words are English, so nothing is read a second time for them here.
    expect(saveAgains.every((again) => !again)).toBe(true);
    log.length = 0;
    session.heard({ text: 'save', woke: false });
    expect(log).toEqual(['dictate:save']);
  });
});

describe('the fixed words of dictation', () => {
  it('matches each word as the speech model writes it, and only when it is all that was said', () => {
    for (const word of DICTATE_START_WORDS) expect(isDictateStart(word), word).toBe(true);
    expect(isDictateStart('Dictate.')).toBe(true);
    expect(isDictateStart('dictate this')).toBe(false);
    for (const word of DICTATE_SAVE_WORDS) expect(dictateEnd(word), word).toBe('save');
    for (const word of DICTATE_SAVE_MISHEARD) expect(dictateEnd(word), word).toBe('save');
    for (const word of DICTATE_DISCARD_WORDS) expect(dictateEnd(word), word).toBe('discard');
    expect(dictateEnd('keep it safe')).toBeNull();
    expect(dictateEnd('Save.')).toBe('save');
    expect(dictateEnd('save some for later')).toBeNull();
  });

  it('shares no word with those that approve a request', () => {
    for (const word of [...DICTATE_START_WORDS, ...DICTATE_SAVE_WORDS, ...DICTATE_SAVE_MISHEARD]) expect(answerOf(word), word).toBeNull();
  });
});

describe('the words that answer a spoken confirmation', () => {
  it('takes each fixed word for yes, as the speech model writes it, and nothing longer', () => {
    for (const heard of ['Yes.', 'yes please', 'Yup.', 'Confirm', 'Confirmed.', 'Approve.', 'Approved!']) {
      expect(answerOf(heard), heard).toBe('approve');
    }
    for (const heard of ['yes and delete the rest', 'approved by nobody', 'I do not approve', 'yup yup', 'okay', 'sure']) {
      expect(answerOf(heard), heard).toBeNull();
    }
  });

  it('shares no yes word with the words that stop a reply or end dictation', () => {
    for (const word of ['yes', 'yes please', 'yup', 'confirm', 'confirmed', 'approve', 'approved']) {
      expect(dictateEnd(word), word).toBeNull();
      expect(isDictateStart(word), word).toBe(false);
      expect(isResume(word), word).toBe(false);
    }
  });
});
