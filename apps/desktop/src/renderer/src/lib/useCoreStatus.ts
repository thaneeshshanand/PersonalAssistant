import { useEffect, useState } from 'react';
import type { SystemStatus } from '@assistant/protocol';
import { core } from './core';

export type CoreState =
  | { phase: 'starting' }
  | { phase: 'running'; status: SystemStatus }
  | { phase: 'failed'; message: string };

/** Tracks whether the core is up, for the status line and the Settings page. */
export function useCoreStatus(): CoreState {
  const [state, setState] = useState<CoreState>({ phase: 'starting' });

  useEffect(() => {
    let cancelled = false;
    const load = (): void => {
      core
        .call('system.status', {})
        .then((status) => {
          if (!cancelled) setState({ phase: 'running', status });
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          const message = error instanceof Error ? error.message : 'Unknown error';
          setState({ phase: 'failed', message });
        });
    };
    load();
    const unsubscribe = window.assistant.onEvent((topic) => {
      if (topic === 'core.ready' || topic === 'core.failed' || topic === 'agent.paused') load();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  return state;
}
