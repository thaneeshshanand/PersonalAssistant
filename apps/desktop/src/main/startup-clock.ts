/**
 * How long the core may take to start. Its own work takes seconds, but before
 * it can open its database it needs its key from the Keychain, and after a
 * rebuild macOS first asks for your login password (README, Installing). That
 * wait is yours, not the core's, so the clock stops while a Keychain request
 * is open and starts afresh once it is answered. A start that never finishes
 * still fails, at the latest after the hard limit.
 */

export const STARTUP_TIMEOUT_MS = 20_000;
/** Even waiting on the Keychain, a start that takes this long has failed. */
export const STARTUP_LIMIT_MS = 10 * 60_000;

export interface ClockTimers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const realClockTimers: ClockTimers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface StartupClock {
  /** A Keychain request has started; the clock stops until it ends. */
  waitStarted(): void;
  /** That request has been answered, one way or the other. */
  waitEnded(): void;
  /** The core started or failed: no more time is kept. */
  stop(): void;
}

export function startupClock(onTimeout: () => void, timers: ClockTimers = realClockTimers): StartupClock {
  let waits = 0;
  let done = false;
  let timer: unknown = null;
  const fail = (): void => {
    if (done) return;
    done = true;
    clear();
    timers.clear(limit);
    onTimeout();
  };
  const clear = (): void => {
    if (timer !== null) timers.clear(timer);
    timer = null;
  };
  const arm = (): void => {
    clear();
    timer = timers.set(fail, STARTUP_TIMEOUT_MS);
  };
  const limit = timers.set(fail, STARTUP_LIMIT_MS);
  arm();
  return {
    waitStarted() {
      if (done) return;
      waits += 1;
      clear();
    },
    waitEnded() {
      if (done || waits === 0) return;
      waits -= 1;
      if (waits === 0) arm();
    },
    stop() {
      done = true;
      clear();
      timers.clear(limit);
    },
  };
}
