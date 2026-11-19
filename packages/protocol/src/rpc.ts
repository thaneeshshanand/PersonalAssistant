import { z } from 'zod';

/**
 * Transport-neutral request/response/event messaging.
 *
 * The same peer runs over an Electron MessagePort on the desktop and will run
 * over a WebSocket when the core is hosted in the cloud. Every inbound message
 * is validated before it is acted on, because the other side of a transport is
 * never assumed to be well-behaved.
 */

const MessageId = z.number().int().nonnegative();
const Name = z.string().min(1).max(128);

const RpcErrorBody = z.object({
  code: z.string().min(1).max(64),
  message: z.string().max(2000),
});

const RequestMessage = z.object({
  kind: z.literal('req'),
  id: MessageId,
  method: Name,
  params: z.unknown(),
});

const SuccessMessage = z.object({
  kind: z.literal('res'),
  id: MessageId,
  ok: z.literal(true),
  result: z.unknown(),
});

const FailureMessage = z.object({
  kind: z.literal('res'),
  id: MessageId,
  ok: z.literal(false),
  error: RpcErrorBody,
});

const EventMessage = z.object({
  kind: z.literal('evt'),
  topic: Name,
  payload: z.unknown(),
});

const WireMessage = z.union([RequestMessage, SuccessMessage, FailureMessage, EventMessage]);

/** An error that is safe to show to the other side of the transport. */
export class RpcError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
  }
}

export interface Transport {
  send(message: unknown): void;
  onMessage(listener: (message: unknown) => void): void;
}

export type RpcHandler = (method: string, params: unknown) => Promise<unknown>;
export type EventListener = (topic: string, payload: unknown) => void;

export interface RpcPeerOptions {
  /** How long a request may wait for its response. Default 30 seconds. */
  timeoutMs?: number;
  /** Called with internal failures that are deliberately not sent over the wire. */
  onInternalError?: (error: unknown, context: string) => void;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class RpcPeer {
  readonly #transport: Transport;
  readonly #handler: RpcHandler;
  readonly #timeoutMs: number;
  readonly #onInternalError: (error: unknown, context: string) => void;
  readonly #pending = new Map<number, PendingRequest>();
  readonly #listeners = new Set<EventListener>();
  #nextId = 1;
  #closed = false;

  constructor(transport: Transport, handler: RpcHandler, options: RpcPeerOptions = {}) {
    this.#transport = transport;
    this.#handler = handler;
    this.#timeoutMs = options.timeoutMs ?? 30_000;
    this.#onInternalError = options.onInternalError ?? (() => {});
    transport.onMessage((message) => this.#receive(message));
  }

  request(method: string, params: unknown, timeoutMs = this.#timeoutMs): Promise<unknown> {
    if (this.#closed) return Promise.reject(new RpcError('closed', 'Connection is closed'));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new RpcError('timeout', `Request "${method}" timed out`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#transport.send({ kind: 'req', id, method, params });
    });
  }

  emit(topic: string, payload: unknown): void {
    if (this.#closed) return;
    this.#transport.send({ kind: 'evt', topic, payload });
  }

  onEvent(listener: EventListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  close(): void {
    this.#closed = true;
    for (const [id, pending] of this.#pending) {
      clearTimeout(pending.timer);
      pending.reject(new RpcError('closed', 'Connection is closed'));
      this.#pending.delete(id);
    }
  }

  #receive(raw: unknown): void {
    if (this.#closed) return;
    const parsed = WireMessage.safeParse(raw);
    if (!parsed.success) {
      this.#onInternalError(parsed.error, 'Dropped a malformed message');
      return;
    }
    const message = parsed.data;
    switch (message.kind) {
      case 'req':
        void this.#serve(message.id, message.method, message.params);
        return;
      case 'res': {
        const pending = this.#pending.get(message.id);
        if (!pending) return;
        this.#pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.ok) pending.resolve(message.result);
        else pending.reject(new RpcError(message.error.code, message.error.message));
        return;
      }
      case 'evt':
        for (const listener of this.#listeners) {
          try {
            listener(message.topic, message.payload);
          } catch (error) {
            this.#onInternalError(error, `Event listener failed for "${message.topic}"`);
          }
        }
        return;
    }
  }

  async #serve(id: number, method: string, params: unknown): Promise<void> {
    try {
      const result = await this.#handler(method, params);
      if (!this.#closed) this.#transport.send({ kind: 'res', id, ok: true, result });
    } catch (error) {
      // Only RpcError details cross the wire; anything else stays local so
      // stack traces and file paths never reach a client.
      const body =
        error instanceof RpcError
          ? { code: error.code, message: error.message }
          : { code: 'internal', message: 'Internal error' };
      if (!(error instanceof RpcError)) this.#onInternalError(error, `Handler failed for "${method}"`);
      if (!this.#closed) this.#transport.send({ kind: 'res', id, ok: false, error: body });
    }
  }
}

/** Two connected in-process transports, for tests and for hosting the core in-process. */
export function createTransportPair(): [Transport, Transport] {
  const listeners: [Array<(message: unknown) => void>, Array<(message: unknown) => void>] = [[], []];
  const make = (self: 0 | 1): Transport => ({
    send(message) {
      // structuredClone mirrors what a real transport does: nothing is shared by reference.
      const copy = structuredClone(message);
      queueMicrotask(() => {
        for (const listener of listeners[self === 0 ? 1 : 0]) listener(copy);
      });
    },
    onMessage(listener) {
      listeners[self].push(listener);
    },
  });
  return [make(0), make(1)];
}
