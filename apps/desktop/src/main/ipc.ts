import { ipcMain, type BrowserWindow, type WebFrameMain } from 'electron';
import { api, events, hostApi, isMethodOf, RpcError, type RpcHandler } from '@assistant/protocol';
import type { CoreProcess } from './core-process';
import { isAppUrl } from './origin';

export const REQUEST_CHANNEL = 'assistant:request';
export const EVENT_CHANNEL = 'assistant:event';

type Reply = { ok: true; result: unknown } | { ok: false; error: { code: string; message: string } };

// A few API calls wait for the user to finish a system dialog.
const CLIENT_REQUEST_TIMEOUT_MS = 10 * 60_000;

const failure = (code: string, message: string): Reply => ({ ok: false, error: { code, message } });

/**
 * The single doorway between the window and the rest of the app. A request is
 * accepted only when it comes from the app's own top-level page and names a
 * method in the public API or the host's own settings; host ports such as
 * secret access are unreachable from here.
 */
export function registerIpc(
  getWindow: () => BrowserWindow | null,
  getCore: () => CoreProcess,
  host: RpcHandler,
): void {
  const isTrusted = (frame: WebFrameMain | null): boolean => {
    const window = getWindow();
    if (!frame || !window || window.isDestroyed()) return false;
    return frame === window.webContents.mainFrame && isAppUrl(frame.url);
  };

  ipcMain.handle(REQUEST_CHANNEL, async (event, method: unknown, params: unknown): Promise<Reply> => {
    if (!isTrusted(event.senderFrame)) return failure('forbidden', 'Untrusted sender');
    if (typeof method !== 'string') return failure('unknown_method', 'Unknown method');

    if (isMethodOf(hostApi, method)) {
      try {
        return { ok: true, result: await host(method, params) };
      } catch (error) {
        if (error instanceof RpcError) return failure(error.code, error.message);
        return failure('internal', 'Internal error');
      }
    }

    if (!isMethodOf(api, method)) return failure('unknown_method', 'Unknown method');
    // Whichever core is running now: it is replaced if it ever stops unexpectedly.
    const core = getCore();
    try {
      await core.ready;
    } catch (error) {
      const reason = error instanceof Error ? ` ${error.message}` : '';
      return failure('core_unavailable', `The assistant core is not running.${reason}`);
    }
    try {
      return { ok: true, result: await core.peer.request(method, params, CLIENT_REQUEST_TIMEOUT_MS) };
    } catch (error) {
      if (error instanceof RpcError) {
        return error.code === 'closed'
          ? failure('core_unavailable', 'The assistant core stopped. It restarts by itself; try again in a moment.')
          : failure(error.code, error.message);
      }
      return failure('internal', 'Internal error');
    }
  });
}

/** Forwards a core event to the window, but only known topics with valid payloads. */
export function forwardEvent(window: BrowserWindow | null, topic: string, payload: unknown): void {
  if (!window || window.isDestroyed()) return;
  if (!Object.hasOwn(events, topic)) return;
  const parsed = events[topic as keyof typeof events].safeParse(payload);
  if (!parsed.success) return;
  window.webContents.send(EVENT_CHANNEL, topic, parsed.data);
}
