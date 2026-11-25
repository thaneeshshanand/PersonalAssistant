import { beforeEach, describe, expect, it } from 'vitest';
import { STARTUP_LIMIT_MS, STARTUP_TIMEOUT_MS, startupClock, type ClockTimers } from '../../src/main/startup-clock';

/** Timers the test moves by hand. */
class Clock implements ClockTimers {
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
let failed: number;

beforeEach(() => {
  clock = new Clock();
  failed = 0;
});

describe('the core start-up clock', () => {
  it('fails a start that takes too long on its own', () => {
    startupClock(() => (failed += 1), clock);
    clock.advance(STARTUP_TIMEOUT_MS - 1);
    expect(failed).toBe(0);
    clock.advance(1);
    expect(failed).toBe(1);
  });

  it('does not count the time macOS spends asking for the Keychain password', () => {
    const start = startupClock(() => (failed += 1), clock);
    clock.advance(5_000);
    start.waitStarted();
    // You take two minutes to find and type your password.
    clock.advance(2 * 60_000);
    expect(failed).toBe(0);
    start.waitEnded();
    // Then the core has its full time again.
    clock.advance(STARTUP_TIMEOUT_MS - 1);
    expect(failed).toBe(0);
    clock.advance(1);
    expect(failed).toBe(1);
  });

  it('keeps waiting while any of several Keychain requests is open', () => {
    const start = startupClock(() => (failed += 1), clock);
    start.waitStarted();
    start.waitStarted();
    start.waitEnded();
    clock.advance(STARTUP_TIMEOUT_MS * 3);
    expect(failed).toBe(0);
    start.waitEnded();
    clock.advance(STARTUP_TIMEOUT_MS);
    expect(failed).toBe(1);
  });

  it('still fails a start that never finishes, even while waiting on the Keychain', () => {
    const start = startupClock(() => (failed += 1), clock);
    start.waitStarted();
    clock.advance(STARTUP_LIMIT_MS);
    expect(failed).toBe(1);
    start.waitEnded();
    clock.advance(STARTUP_LIMIT_MS);
    expect(failed).toBe(1);
  });

  it('stops counting once the core has started', () => {
    const start = startupClock(() => (failed += 1), clock);
    start.stop();
    start.waitStarted();
    start.waitEnded();
    clock.advance(STARTUP_LIMIT_MS * 2);
    expect(failed).toBe(0);
  });

  it('ignores an end with no start', () => {
    const start = startupClock(() => (failed += 1), clock);
    start.waitEnded();
    clock.advance(STARTUP_TIMEOUT_MS);
    expect(failed).toBe(1);
  });
});
