import { api, createClient, RpcError } from '@assistant/protocol';

type Reply = { ok: true; result: unknown } | { ok: false; error: { code: string; message: string } };

/** Typed client for the core's public API, carried over the preload bridge. */
export const core = createClient(api, {
  async request(method, params) {
    const reply = (await window.assistant.request(method, params)) as Reply;
    if (reply.ok) return reply.result;
    throw new RpcError(reply.error.code, reply.error.message);
  },
});
