import { randomUUID } from 'node:crypto';
import type { ApprovalOutcome, ApprovalRequest, RiskTier, SecondOpinion } from '@assistant/protocol';
import type { Clock } from '../ports';

export const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;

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
}

export interface ApprovalAnswer {
  outcome: ApprovalOutcome;
  /** The user asked for this kind of action to be allowed from now on. */
  always: boolean;
}

export interface ApprovalEvents {
  requested(request: ApprovalRequest): void;
  resolved(id: string, outcome: ApprovalOutcome): void;
}

interface Pending {
  request: ApprovalRequest;
  finish: (outcome: ApprovalOutcome, always?: boolean) => void;
}

/**
 * Holds actions that are waiting for the user's decision. The only way an
 * action is approved is a client calling resolve(); silence, a timeout or a
 * cancelled turn all count as "no".
 */
export class ApprovalBroker {
  readonly #clock: Clock;
  readonly #events: ApprovalEvents;
  readonly #timeoutMs: number;
  readonly #pending = new Map<string, Pending>();

  constructor(clock: Clock, events: ApprovalEvents, timeoutMs = APPROVAL_TIMEOUT_MS) {
    this.#clock = clock;
    this.#events = events;
    this.#timeoutMs = timeoutMs;
  }

  request(ask: ApprovalAsk, signal: AbortSignal): Promise<ApprovalAnswer> {
    if (signal.aborted) return Promise.resolve({ outcome: 'cancelled', always: false });

    const now = this.#clock.now();
    const request: ApprovalRequest = {
      id: randomUUID(),
      ...ask,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + this.#timeoutMs).toISOString(),
    };

    return new Promise<ApprovalAnswer>((resolve) => {
      const onAbort = (): void => finish('cancelled');
      const timer = setTimeout(() => finish('expired'), this.#timeoutMs);
      const finish = (outcome: ApprovalOutcome, always = false): void => {
        if (!this.#pending.delete(request.id)) return;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        this.#events.resolved(request.id, outcome);
        resolve({ outcome, always });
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

  pending(): ApprovalRequest[] {
    return [...this.#pending.values()].map((entry) => entry.request);
  }
}
