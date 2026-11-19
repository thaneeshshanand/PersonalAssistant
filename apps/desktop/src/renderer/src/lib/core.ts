import { api, createClient, hostApi, RpcError, type Requester } from '@assistant/protocol';

type Reply = { ok: true; result: unknown } | { ok: false; error: { code: string; message: string } };

const bridge: Requester = {
  // Time limits are applied by the main process, so the optional third argument is unused here.
  async request(method, params) {
    const reply = (await window.assistant.request(method, params)) as Reply;
    if (reply.ok) return reply.result;
    throw new RpcError(reply.error.code, reply.error.message);
  },
};

/** Typed client for the core's public API, carried over the preload bridge. */
export const core = createClient(api, bridge);

/** Typed client for the app's own settings, such as starting at login. */
export const host = createClient(hostApi, bridge);
