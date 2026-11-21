import { useEffect, useRef, useState, type RefObject } from 'react';
import { host } from './core';
import { errorMessage } from './format';

/** How long the dictated words must stay unchanged before the countdown to sending starts. */
export const QUIET_MS = 2000;
/** The countdown shown before sending, in seconds. */
export const COUNTDOWN_SECONDS = 3;
/** Listening with no words for this long ends hands-free. */
export const NO_WORDS_MS = 30_000;

export type HandsFreePhase = 'off' | 'waiting' | 'listening';

/**
 * Hands-free talk: once the reply has been read out, Dictation is started in
 * the message box; once what was said has stood still for a moment, it is
 * sent after a short countdown that typing or Escape stops.
 *
 * Dictation is started only when nothing is being said and no reply is under
 * way, so the assistant never hears itself. It never answers an approval: it
 * only types into the message box, and hands-free ends when an approval is
 * asked for. It is never stored, so it is off whenever the app starts.
 */
export function useHandsFree(options: {
  /** A reply is under way or being read out. */
  busy: boolean;
  /** Something stops listening for now, such as an approval waiting. */
  held: boolean;
  draft: string;
  box: RefObject<HTMLTextAreaElement | null>;
  /** Sends the draft; false when it could not be sent. */
  send: () => Promise<boolean>;
  onError: (message: string) => void;
}) {
  const { busy, held, draft, box } = options;
  const [phase, setPhase] = useState<HandsFreePhase>('off');
  const [countdown, setCountdown] = useState<number | null>(null);
  /** You started typing: what is in the box is yours to send. */
  const [typing, setTyping] = useState(false);
  const sending = useRef(false);
  const latest = useRef(options);
  latest.current = options;

  /** Ends Dictation by taking the keyboard away from the message box. */
  const endDictation = (): void => {
    if (document.activeElement === box.current) box.current?.blur();
  };

  const stop = (): void => {
    setPhase((current) => {
      if (current === 'listening') endDictation();
      return 'off';
    });
    setCountdown(null);
    setTyping(false);
  };

  const start = (): void => {
    setTyping(false);
    setPhase('waiting');
  };

  // Listen once nothing is being said and no reply is under way.
  useEffect(() => {
    if (phase !== 'waiting' || busy || held) return;
    setPhase('listening');
    setTyping(false);
    sending.current = false;
    box.current?.focus();
    host.call('host.dictation.start', {}).catch((cause: unknown) => {
      stop();
      latest.current.onError(errorMessage(cause));
    });
  }, [phase, busy, held]);

  // A reply has begun, whether sent by the countdown or by hand: listen again after it.
  useEffect(() => {
    if (phase !== 'listening' || !busy) return;
    endDictation();
    setCountdown(null);
    setPhase('waiting');
  }, [phase, busy]);

  // When the words stand still, count down; any change starts the wait again.
  useEffect(() => {
    setCountdown(null);
    if (phase !== 'listening' || typing || draft.trim() === '' || sending.current) return;
    const quiet = setTimeout(() => setCountdown(COUNTDOWN_SECONDS), QUIET_MS);
    return () => clearTimeout(quiet);
  }, [phase, typing, draft]);

  useEffect(() => {
    if (countdown === null) return;
    if (countdown > 0) {
      const tick = setTimeout(() => setCountdown(countdown - 1), 1000);
      return () => clearTimeout(tick);
    }
    setCountdown(null);
    sending.current = true;
    endDictation();
    void latest.current.send().then((sent) => {
      if (!sent) stop();
    });
    return undefined;
  }, [countdown]);

  // Silence for too long ends it.
  useEffect(() => {
    if (phase !== 'listening') return;
    const idle = setTimeout(stop, NO_WORDS_MS);
    return () => clearTimeout(idle);
  }, [phase, draft]);

  // Leaving the window ends it, so that Dictation can never type somewhere else.
  useEffect(() => {
    if (phase === 'off') return;
    window.addEventListener('blur', stop);
    return () => window.removeEventListener('blur', stop);
  }, [phase]);

  return {
    on: phase !== 'off',
    listening: phase === 'listening',
    countdown,
    typing,
    toggle: () => (phase === 'off' ? start() : stop()),
    stop,
    /** Call for keys typed in the message box: typing takes over from the countdown. */
    typed: () => {
      if (phase !== 'off') {
        setTyping(true);
        setCountdown(null);
      }
    },
  };
}
