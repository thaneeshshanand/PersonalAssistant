import { useEffect, useRef, useState } from 'react';
import type { ApprovalRequest, VoiceState } from '@assistant/protocol';
import { approvalLines, NEEDS_CLICK } from './approval-lines';
import { host } from './core';
import { useCoreEvent } from './events';
import { speaker } from './speech';

export { NEEDS_CLICK };

const OFF: VoiceState = { state: 'off', approvalId: null, again: false };

/**
 * The chat's part in always listening (D-113). The voice session runs in the
 * main process; here the chat reads out what the session is waiting on and
 * says when it is reading aloud, so the session knows when the reading ends.
 *
 * What is read for a spoken confirmation is the request's own title, built by
 * the core from the checked input, never the model's words (D-109). Whether a
 * heard word is a yes is decided by the session, not here.
 */
export function useVoiceSession(options: { approvals: ApprovalRequest[]; speaking: boolean }) {
  const [state, setState] = useState<VoiceState>(OFF);
  useCoreEvent('host.voice.state', setState);
  const active = state.state !== 'off';

  // Reading aloud, with either voice, is told to the session; so is its end when the session stops.
  const told = useRef(false);
  useEffect(() => {
    const now = active && options.speaking;
    if (now === told.current) return;
    told.current = now;
    void host.call('host.voice.speaking', { speaking: now }).catch(() => undefined);
  }, [active, options.speaking]);

  // Each confirmation, and each second asking, is read once.
  const read = useRef<string | null>(null);
  useEffect(() => {
    if (state.state !== 'confirming' && state.state !== 'needs-click') {
      read.current = null;
      return;
    }
    const key = `${state.state}:${state.approvalId}:${String(state.again)}`;
    if (read.current === key) return;
    if (state.state === 'needs-click') {
      read.current = key;
      speaker.sayAside([NEEDS_CLICK]);
      return;
    }
    const request = options.approvals.find((item) => item.id === state.approvalId);
    // Only a request the core marked for a spoken answer is read out.
    if (!request || !(request.spokenAnswer || request.spokenApproval)) return;
    read.current = key;
    // The session is told when this has been read to its last word; for a
    // request read out in full it listens for the yes only after that (D-137).
    const { id } = request;
    speaker.sayAside(approvalLines(request, state.again), () => {
      void host.call('host.voice.readOut', { id }).catch(() => undefined);
    });
  }, [state, options.approvals]);

  return { state, active };
}

/** What the status line says the session is doing. */
export function voiceStatus(state: VoiceState['state'], phrase: string, interruptible = false, stopped = false): string {
  switch (state) {
    case 'waiting':
      return stopped
        ? `Stopped. Say "${phrase}, continue" to go on, or "${phrase}" and what you want.`
        : `Always listening. Say "${phrase}" and what you want.`;
    case 'request':
      return 'Listening. Go ahead.';
    case 'replying':
      return interruptible
        ? 'Answering. Say stop or wait to interrupt.'
        : 'Answering. The microphone is off while I speak.';
    case 'follow-up':
      return stopped
        ? 'Stopped. Say continue to go on, or ask something else.'
        : 'Listening for anything else, without the name.';
    case 'confirming':
      return 'Say yes or no, or answer below.';
    case 'needs-click':
      return 'This needs your approval below; a spoken yes cannot give it.';
    case 'dictating':
      return 'Taking dictation into the open note. Say save note or cancel to end.';
    case 'off':
      return '';
  }
}
