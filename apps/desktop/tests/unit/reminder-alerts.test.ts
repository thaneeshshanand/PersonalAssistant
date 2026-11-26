import { ALERT_SENTENCE_LIMIT, ALERT_SENTENCES_LIMIT } from '@assistant/protocol';
import { beforeEach, describe, expect, it } from 'vitest';
import { alertWords, QUIET_CHECK_MS, QUIET_WAIT_MS, ReminderAlerts, SOUND_CAP_MS } from '../../src/main/reminder-alerts';
import type { Timers } from '../../src/main/voice-session';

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
let quiet: boolean;
let mayRead: boolean;
/** Ends the sound that is playing, as the card's page would. */
let heard: Array<() => void>;
let alerts: ReminderAlerts;

/** Lets the promise a finished sound settled run its course. */
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
};
const finishSound = async (): Promise<void> => {
  heard.shift()?.();
  await settle();
};

beforeEach(() => {
  clock = new Clock();
  log = [];
  quiet = true;
  mayRead = true;
  heard = [];
  alerts = new ReminderAlerts(
    {
      quiet: () => quiet,
      hush: (on) => log.push(on ? 'hush' : 'free'),
      sound: (say) => {
        log.push(`sound:${say.join(' ')}`);
        return new Promise((resolve) => heard.push(resolve));
      },
      silence: () => log.push('silence'),
      mayRead: () => mayRead,
    },
    clock,
  );
});

describe('the sound of a due reminder', () => {
  it('turns the microphone off, chimes and reads the reminder after the fixed word, then frees the microphone', async () => {
    alerts.ring('Start cooking');
    expect(log).toEqual(['hush', 'sound:Reminder. Start cooking.']);
    await finishSound();
    expect(log).toEqual(['hush', 'sound:Reminder. Start cooking.', 'free']);
  });

  it('only chimes for a notice that is not a reminder', () => {
    alerts.ring(null);
    expect(log).toEqual(['hush', 'sound:']);
  });

  it('reads no reminder when reading is switched off or the assistant is paused', () => {
    mayRead = false;
    alerts.ring('Start cooking');
    expect(log).toEqual(['hush', 'sound:']);
  });

  it('waits while something else is being said or heard, and sounds once it is quiet', () => {
    quiet = false;
    alerts.ring('Start cooking');
    clock.advance(QUIET_CHECK_MS * 5);
    expect(log).toEqual([]);
    quiet = true;
    clock.advance(QUIET_CHECK_MS);
    expect(log).toEqual(['hush', 'sound:Reminder. Start cooking.']);
  });

  it('sounds anyway after a minute of waiting, so a reminder is never lost', () => {
    quiet = false;
    alerts.ring('Start cooking');
    clock.advance(QUIET_WAIT_MS);
    expect(log).toEqual(['hush', 'sound:Reminder. Start cooking.']);
  });

  it('sounds one reminder at a time, in the order they came due', async () => {
    alerts.ring('First');
    alerts.ring('Second');
    expect(log).toEqual(['hush', 'sound:Reminder. First.']);
    await finishSound();
    expect(log.slice(2)).toEqual(['free', 'hush', 'sound:Reminder. Second.']);
  });

  it('gives up on a sound that never ends, so the microphone is not held off', () => {
    alerts.ring('Start cooking');
    clock.advance(SOUND_CAP_MS);
    expect(log.slice(-2)).toEqual(['silence', 'free']);
  });

  it('goes silent and forgets what was waiting once every card has been answered', async () => {
    alerts.ring('First');
    alerts.ring('Second');
    alerts.stop();
    expect(log.slice(-2)).toEqual(['silence', 'free']);
    await finishSound();
    clock.advance(SOUND_CAP_MS);
    expect(log.filter((entry) => entry.startsWith('sound'))).toEqual(['sound:Reminder. First.']);
    expect(log.filter((entry) => entry === 'free')).toHaveLength(1);
  });
});

describe('what is read for a reminder', () => {
  it('leaves out code, link addresses and markup, as for a reply', () => {
    expect(alertWords('Call **Sam** at `555` see https://example.com/x <b>now</b>')).toEqual([
      'Reminder.',
      'Call Sam at 555 see now.',
    ]);
  });

  it('reads no more than a few sentences, each cut to size', () => {
    const words = alertWords(`${'a'.repeat(1000)}. ${Array.from({ length: 30 }, (_, index) => `Line ${index}.`).join(' ')}`);
    expect(words).toHaveLength(ALERT_SENTENCES_LIMIT);
    expect(words[1]!.length).toBeLessThanOrEqual(ALERT_SENTENCE_LIMIT);
  });

  it('reads only the fixed word for a reminder with nothing worth saying', () => {
    expect(alertWords('```\ncode\n```')).toEqual(['Reminder.']);
  });
});
