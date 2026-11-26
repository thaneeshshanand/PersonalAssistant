import { useEffect, useRef, useState } from 'react';
import type { ListenState } from '@assistant/protocol';
import { host } from './core';
import { useCoreEvent } from './events';
import { errorMessage } from './format';

const OFF: ListenState = { state: 'off', problem: null };

const PROBLEMS: Record<NonNullable<ListenState['problem']>, string> = {
  microphone: 'The microphone could not be opened. Check System Settings, Privacy & Security, Microphone.',
  model: 'The speech model could not be started.',
};

/**
 * Listening in the app (D-102): the listening window turns what you say into
 * text on this Mac, and each piece of it is handed to `onHeard`. Nothing is
 * sent by itself; what was heard only lands in the message box.
 */
export function useListening(options: {
  /** `send`: the voice session heard a request after the wake phrase, to be sent at once (D-113). */
  onHeard: (text: string, send: boolean) => void;
  onError: (message: string) => void;
}) {
  const [state, setState] = useState<ListenState>(OFF);
  const latest = useRef(options);
  latest.current = options;

  useCoreEvent('host.listen.state', (next) => {
    setState(next);
    if (next.state === 'off' && next.problem !== null) latest.current.onError(PROBLEMS[next.problem]);
  });
  useCoreEvent('host.listen.heard', ({ text, send }) => latest.current.onHeard(text, send));

  // Hands-free changes how it listens as a reply starts and ends, so answers
  // can come back out of order: only the latest request's answer counts.
  const asked = useRef(0);
  const begin = (interrupt: boolean): void => {
    const mine = (asked.current += 1);
    setState({ state: 'loading', problem: null });
    host.call('host.listen.start', interrupt ? { interrupt: true } : {}).then(
      (next) => {
        if (mine === asked.current) setState(next);
      },
      (cause: unknown) => {
        if (mine !== asked.current) return;
        setState(OFF);
        // Listening for stop words is a help, not something you asked for: it fails quietly.
        if (!interrupt) latest.current.onError(errorMessage(cause));
      },
    );
  };
  const start = (): void => begin(false);
  /** Hear stop words only, while a reply is under way (D-124). No text comes back. */
  const guard = (): void => begin(true);
  const stop = (): void => {
    const mine = (asked.current += 1);
    const settle = (next: ListenState): void => {
      if (mine === asked.current) setState(next);
    };
    void host.call('host.listen.stop', {}).then(settle, () => settle(OFF));
  };

  // Leaving the chat stops listening.
  const on = state.state !== 'off';
  const onRef = useRef(on);
  onRef.current = on;
  useEffect(
    () => () => {
      if (onRef.current) void host.call('host.listen.stop', {}).catch(() => undefined);
    },
    [],
  );

  return {
    on,
    loading: state.state === 'loading',
    listening: state.state === 'listening' || state.state === 'hearing',
    /** Someone is speaking now; what they say arrives once they pause. */
    hearing: state.state === 'hearing',
    toggle: () => (on ? stop() : start()),
    start,
    guard,
    stop,
  };
}
