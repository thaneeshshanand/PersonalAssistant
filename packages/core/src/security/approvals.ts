import { randomUUID } from 'node:crypto';
import type { ApprovalOutcome, ApprovalRequest, RiskTier, SecondOpinion } from '@assistant/protocol';
import type { Clock } from '../ports';

export const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;
/** A spoken confirmation is answered at once or not at all (D-109). */
export const SPOKEN_TIMEOUT_MS = 20 * 1000;

export interface ApprovalAsk {
  conversationId: string | null;
  turnId: string | null;
  tool: string;
  title: string;
  fields: Array<{ label: string; value: string }>;
  risk: RiskTier;
  reasons: string[];
  alwaysAllowLabel: string | null;
  secondOpinion: SecondOpinion | null;
  /** A spoken yes may answer it (D-109). Such a request expires after SPOKEN_TIMEOUT_MS. */
  spokenAnswer: boolean;
  /** Read out in full, a spoken yes may answer it too (D-137). It waits as long as any request, and keeps its buttons. */
  spokenApproval: boolean;
}

export interface ApprovalAnswer {
  outcome: ApprovalOutcome;
  /** The user asked for this kind of action to be allowed from now on. */
  always: boolean;
  /** The answer was heard, not clicked. */
  spoken: boolean;
}

export interface ApprovalEvents {
  requested(request: ApprovalRequest): void;
  resolved(id: string, outcome: ApprovalOutcome): void;
}

interface Pending {
  request: ApprovalRequest;
  finish: (outcome: ApprovalOutcome, always?: boolean, spoken?: boolean) => void;
}

/**
 * Holds actions that are waiting for the user's decision. The only way an
 * action is approved is a client calling resolve(), or, for a request marked
 * for a spoken answer only, the main process calling resolveSpoken(); silence,
 * a timeout or a cancelled turn all count as "no".
 */
export class ApprovalBroker {
  readonly #clock: Clock;
  readonly #events: ApprovalEvents;
  readonly #timeoutMs: number;
  readonly #spokenTimeoutMs: number;
  readonly #pending = new Map<string, Pending>();

  constructor(
    clock: Clock,
    events: ApprovalEvents,
    timeoutMs = APPROVAL_TIMEOUT_MS,
    spokenTimeoutMs = SPOKEN_TIMEOUT_MS,
  ) {
    this.#clock = clock;
    this.#events = events;
    this.#timeoutMs = timeoutMs;
    this.#spokenTimeoutMs = Math.min(spokenTimeoutMs, timeoutMs);
  }

  request(ask: ApprovalAsk, signal: AbortSignal): Promise<ApprovalAnswer> {
    if (signal.aborted) return Promise.resolve({ outcome: 'cancelled', always: false, spoken: false });

    const now = this.#clock.now();
    const timeoutMs = ask.spokenAnswer ? this.#spokenTimeoutMs : this.#timeoutMs;
    const request: ApprovalRequest = {
      id: randomUUID(),
      ...ask,
      // A spoken confirmation never offers a standing approval.
      alwaysAllowLabel: ask.spokenAnswer ? null : ask.alwaysAllowLabel,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + timeoutMs).toISOString(),
    };

    return new Promise<ApprovalAnswer>((resolve) => {
      const onAbort = (): void => finish('cancelled');
      const timer = setTimeout(() => finish('expired'), timeoutMs);
      const finish = (outcome: ApprovalOutcome, always = false, spoken = false): void => {
        if (!this.#pending.delete(request.id)) return;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        this.#events.resolved(request.id, outcome);
        resolve({ outcome, always, spoken });
      };
      this.#pending.set(request.id, { request, finish });
      signal.addEventListener('abort', onAbort, { once: true });
      this.#events.requested(request);
    });
  }

  /**
   * Called on behalf of the user. Returns false when the request is no longer
   * pending, or when "always" was chosen for a request that does not offer it.
   */
  resolve(id: string, decision: 'approve' | 'always' | 'deny'): boolean {
    const pending = this.#pending.get(id);
    if (!pending) return false;
    if (decision === 'always' && pending.request.alwaysAllowLabel === null) return false;
    if (decision === 'deny') pending.finish('denied');
    else pending.finish('approved', decision === 'always');
    return true;
  }

  /**
   * What was heard, on behalf of the user (D-109, D-137). Returns false, and
   * changes nothing, unless the request is pending and the core marked it for
   * a spoken answer: a spoken word never answers a request that needs a click.
   */
  resolveSpoken(id: string, decision: 'approve' | 'deny'): boolean {
    const pending = this.#pending.get(id);
    if (!pending || !(pending.request.spokenAnswer || pending.request.spokenApproval)) return false;
    pending.finish(decision === 'deny' ? 'denied' : 'approved', false, true);
    return true;
  }

  pending(): ApprovalRequest[] {
    return [...this.#pending.values()].map((entry) => entry.request);
  }
}
