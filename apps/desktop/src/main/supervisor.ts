import { startCore, type CoreProcess, type CoreProcessOptions } from './core-process';

const RESTART_DELAY_MS = 500;
const RESTART_WINDOW_MS = 60_000;
const MAX_RESTARTS_IN_WINDOW = 3;

export interface CoreSupervisor {
  /** The core in use. While a restart is under way this is the one that stopped. */
  current(): CoreProcess;
  stop(): void;
}

/**
 * Keeps a core running. If it stops without being asked to, a new one is
 * started in its place. Work in progress dies with the old one: a tool call
 * that was waiting for approval is simply never run, and the pause switch,
 * permissions and everything else kept in the database carry over.
 */
export function superviseCore(options: Omit<CoreProcessOptions, 'onExit'>): CoreSupervisor {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const restarts: number[] = [];
  let current = launch();

  function launch(): CoreProcess {
    let cameUp = false;
    const core = startCore({
      ...options,
      onExit: () => {
        if (!stopped) recover(cameUp);
      },
    });
    core.ready.then(
      () => {
        cameUp = true;
      },
      () => {},
    );
    return core;
  }

  function recover(cameUp: boolean): void {
    const now = Date.now();
    while (restarts.length > 0 && now - restarts[0]! > RESTART_WINDOW_MS) restarts.shift();

    // A core that never came up will not do better on a second try, and one
    // that keeps falling over should not be restarted for ever.
    if (!cameUp) {
      options.onEvent('core.failed', { message: 'The assistant core could not start.' });
      return;
    }
    if (restarts.length >= MAX_RESTARTS_IN_WINDOW) {
      console.error('[main] The core keeps stopping; not restarting it again.');
      options.onEvent('core.failed', { message: 'The assistant core keeps stopping. Quit and reopen the app.' });
      return;
    }
    restarts.push(now);
    console.error('[main] The core stopped unexpectedly; restarting it.');
    options.onEvent('core.failed', { message: 'The assistant core stopped and is restarting.' });
    timer = setTimeout(() => {
      timer = null;
      if (!stopped) current = launch();
    }, RESTART_DELAY_MS);
  }

  return {
    current: () => current,
    stop() {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      current.stop();
    },
  };
}
