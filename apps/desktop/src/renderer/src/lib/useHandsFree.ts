import { useEffect, useRef, useState } from 'react';

/** The countdown shown before sending, in seconds. */
export const COUNTDOWN_SECONDS = 3;
/** Listening with no words for this long ends hands-free. */
export const NO_WORDS_MS = 30_000;

export type HandsFreePhase = 'off' | 'waiting' | 'listening';

/** What hands-free needs from listening in the app (useListening). */
export interface Listener {
  on: boolean;
  hearing: boolean;
  start(): void;
  /** Hear stop words only; nothing heard comes back as text (D-124). */
  guard(): void;
  stop(): void;
}

/**
 * Hands-free talk: once the reply has been read out, the app listens; what
 * you say is added to the message box, and once you have paused it is sent
 * after a short countdown that typing, speaking again or Escape stops.
 *
 * The end of what you say is heard by the listening window (D-103), not
 * guessed from the message box standing still. It listens for your words only
 * when nothing is being said and no reply is under way, so the assistant never
 * hears itself. While a reply is under way it can hear a stop word, and
 * nothing else, if the natural voice is reading (D-124). It never answers an
 * approval: what is heard only goes into the
 * message box, and hands-free ends when an approval is asked for. It is never
 * stored, so it is off whenever the app starts.
 */
export function useHandsFree(options: {
  /** A reply is under way or being read out. */
  busy: boolean;
  /** Something stops listening for now, such as an approval waiting. */
  held: boolean;
  /** A reply can be stopped by voice: the setting is on and the natural voice reads. */
  interruptible: boolean;
  draft: string;
  listen: Listener;
  /** Sends the draft; false when it could not be sent. */
  send: () => Promise<boolean>;
}) {
  const { busy, held, draft, listen, interruptible } = options;
  const [phase, setPhase] = useState<HandsFreePhase>('off');
  const [countdown, setCountdown] = useState<number | null>(null);
  /** You started typing: what is in the box is yours to send. */
  const [typing, setTyping] = useState(false);
  /** Listening was stopped by hands-free itself, to send; that is not the end of hands-free. */
  const sending = useRef(false);
  const latest = useRef(options);
  latest.current = options;

  const stop = (): void => {
    setPhase('off');
    setCountdown(null);
    setTyping(false);
    if (latest.current.listen.on) latest.current.listen.stop();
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
    listen.start();
  }, [phase, busy, held]);

  // While the reply is under way, hear a stop word. Once it has ended, or
  // something holds listening, that stops before listening for words begins.
  useEffect(() => {
    if (phase !== 'waiting' || !busy || held || !interruptible) return;
    listen.guard();
    return () => {
      if (latest.current.listen.on) latest.current.listen.stop();
    };
  }, [phase, busy, held, interruptible]);

  // A reply has begun, whether sent by the countdown or by hand: stop, and listen again after it.
  useEffect(() => {
    if (phase !== 'listening' || !busy) return;
    sending.current = true;
    if (listen.on) listen.stop();
    setCountdown(null);
    setPhase('waiting');
  }, [phase, busy]);

  // Listening ended without hands-free asking (the window was left, the
  // microphone failed, it was switched off): hands-free ends too.
  useEffect(() => {
    if (phase === 'listening' && !listen.on && !sending.current) stop();
  }, [phase, listen.on]);

  // Once words have arrived and you have paused, count down; speaking again starts the wait again.
  useEffect(() => {
    setCountdown(null);
    if (phase !== 'listening' || typing || listen.hearing || draft.trim() === '' || sending.current) return;
    setCountdown(COUNTDOWN_SECONDS);
  }, [phase, typing, draft, listen.hearing]);

  useEffect(() => {
    if (countdown === null) return;
    if (countdown > 0) {
      const tick = setTimeout(() => setCountdown(countdown - 1), 1000);
      return () => clearTimeout(tick);
    }
    setCountdown(null);
    // Stop listening first, so that nothing said now lands after the send.
    sending.current = true;
    if (latest.current.listen.on) latest.current.listen.stop();
    void latest.current.send().then((sent) => {
      if (!sent) stop();
    });
    return undefined;
  }, [countdown]);

  // Silence for too long ends it.
  useEffect(() => {
    if (phase !== 'listening' || listen.hearing) return;
    const idle = setTimeout(stop, NO_WORDS_MS);
    return () => clearTimeout(idle);
  }, [phase, draft, listen.hearing]);

  // Leaving the window ends it; the host stops listening then too.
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
