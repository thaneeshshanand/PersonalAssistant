import { app } from 'electron';

/**
 * The one place that decides which URLs count as "the app". Everything else
 * (navigation locks, request filtering, IPC sender checks) asks here.
 */

export const APP_SCHEME = 'app';
export const APP_HOST = 'assistant';
export const APP_URL = `${APP_SCHEME}://${APP_HOST}/index.html`;

/** The Vite dev server, honoured only in unpackaged builds and only on loopback. */
export function devServerUrl(): URL | null {
  if (app.isPackaged) return null;
  const raw = process.env['ELECTRON_RENDERER_URL'];
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    return url.protocol === 'http:' && loopback ? url : null;
  } catch {
    return null;
  }
}

export function rendererEntryUrl(): string {
  return devServerUrl()?.toString() ?? APP_URL;
}

/** True for pages the app itself serves. */
export function isAppUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol === `${APP_SCHEME}:` && url.host === APP_HOST) return true;
  const dev = devServerUrl();
  return dev !== null && url.protocol === dev.protocol && url.host === dev.host;
}

/** True for requests the renderer is allowed to make at all. */
export function isAllowedRequest(raw: string): boolean {
  if (isAppUrl(raw)) return true;
  const dev = devServerUrl();
  if (dev === null) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  // Development only: hot-reload socket and the DevTools front end.
  if (url.protocol === 'ws:' && url.host === dev.host) return true;
  return url.protocol === 'devtools:';
}
