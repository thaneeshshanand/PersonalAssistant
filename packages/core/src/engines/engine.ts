import type { z } from 'zod';
import type { Effort, RoutingTable } from '@assistant/protocol';

/**
 * An engine turns a conversation and a list of tools into model output. It is
 * the only part of the core that knows about a particular model provider.
 *
 * An engine never executes a tool. It reports that the model wants one through
 * `executeTool`, which leads to the gateway, and passes the answer back.
 */

export interface EngineTool {
  name: string;
  description: string;
  input: z.ZodObject;
  readOnly: boolean;
}

export interface HistoryMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface EngineTurnInput {
  systemPrompt: string;
  /** Earlier messages of the conversation, oldest first. */
  history: HistoryMessage[];
  userMessage: string;
  model: string;
  effort: Effort;
  tools: EngineTool[];
  executeTool(name: string, input: unknown): Promise<{ ok: boolean; content: string }>;
  signal: AbortSignal;
}

/** A single question with a text answer: no tools, no conversation. */
export interface CompletionInput {
  systemPrompt: string;
  prompt: string;
  model: string;
  effort: Effort;
  signal: AbortSignal;
}

export type EngineEvent =
  | { type: 'text_delta'; text: string }
  /** The provider's own name for the model that is answering. */
  | { type: 'model_resolved'; model: string }
  | {
      type: 'finished';
      reason: 'completed' | 'cancelled' | 'turn_limit' | 'error';
      /** A message that is safe to show the user, when the reason is "error". */
      error?: string;
    };

export interface AgentEngine {
  readonly id: string;
  /**
   * This provider's model and effort for each tier, before the user changes
   * anything. Null when the models are only known once the provider has been
   * asked what it offers, which needs a key.
   */
  readonly defaultRouting: RoutingTable | null;
  runTurn(input: EngineTurnInput): AsyncIterable<EngineEvent>;
  /** Used for small internal judgements such as grading a request. */
  complete(input: CompletionInput): Promise<string>;
}

/** A minimal async queue so callback-style producers can feed an async iterator. */
export function createEventQueue<T>(): {
  push(item: T): void;
  close(): void;
  [Symbol.asyncIterator](): AsyncIterator<T>;
} {
  const items: T[] = [];
  let closed = false;
  let wake: (() => void) | null = null;
  const notify = (): void => {
    wake?.();
    wake = null;
  };
  return {
    push(item) {
      items.push(item);
      notify();
    },
    close() {
      closed = true;
      notify();
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (items.length > 0) yield items.shift() as T;
        if (closed) return;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
  };
}
