import { z } from 'zod';
import type { Contract } from '../contract';
import { Id } from './shapes';

/**
 * Requests to the core that only the app's main process makes, for the voice
 * session (D-109). They are kept out of `api` on purpose: the main process
 * passes the window only methods of `api` and `hostApi`, so the page cannot
 * call these. Nor are they tools, so the model cannot either.
 */
export const voiceApi = {
  /**
   * Answers a spoken confirmation with what was heard. Refused (resolved:
   * false) unless the pending request has `spokenAnswer` or `spokenApproval`.
   * There is no "always": a spoken yes never saves a standing approval.
   */
  'approvals.resolveSpoken': {
    params: z.object({ id: Id, decision: z.enum(['approve', 'deny']) }).strict(),
    result: z.object({ resolved: z.boolean() }),
  },
  /**
   * Whether the user has switched "approve by voice" on (D-137). The main
   * process says so after its native dialog, and again each time it starts
   * the core. The core keeps it in memory only and starts with it off, so
   * anything that goes wrong leaves it off.
   */
  'voice.approval': {
    params: z.object({ on: z.boolean() }).strict(),
    result: z.object({ on: z.boolean() }),
  },
} satisfies Contract;

export type VoiceApi = typeof voiceApi;
