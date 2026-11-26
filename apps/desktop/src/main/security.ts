import { join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, net, protocol, session, type Session } from 'electron';
import { APP_HOST, APP_SCHEME, devServerUrl, isAllowedRequest, isAppUrl } from './origin';

/**
 * The renderer shows model output and other untrusted text, so it is treated
 * as hostile: it gets no Node access, no network beyond the app's own files,
 * no permissions, and cannot navigate anywhere else.
 */

const UI_PARTITION = 'assistant-ui';

// Scripts and styles come only from the app's own files: nothing inline, nothing remote.
export const PRODUCTION_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

// Vite's hot reload needs an inline bootstrap script and a websocket.
const DEVELOPMENT_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self' ws://localhost:* ws://127.0.0.1:*",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

/** Must run before the app is ready. */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

/** In-memory session used only by the app window: nothing it stores survives a restart. */
export function createUiSession(rendererRoot: string): Session {
  const ui = session.fromPartition(UI_PARTITION);

  ui.protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== APP_HOST) return new Response('Not found', { status: 404 });

    const requested = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const filePath = normalize(join(rendererRoot, requested));
    if (!filePath.startsWith(rendererRoot + sep)) {
      return new Response('Forbidden', { status: 403 });
    }

    try {
      const file = await net.fetch(pathToFileURL(filePath).toString());
      const headers = new Headers(file.headers);
      headers.set('Content-Security-Policy', PRODUCTION_CSP);
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(file.body, { status: file.status, headers });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });

  // Anything that is not the app's own content never leaves the machine.
  ui.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isAllowedRequest(details.url) });
  });

  if (devServerUrl() !== null) {
    ui.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [DEVELOPMENT_CSP],
          'X-Content-Type-Options': ['nosniff'],
        },
      });
    });
  }

  // Camera, microphone, location, notifications, clipboard and the rest: no.
  ui.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ui.setPermissionCheckHandler(() => false);

  return ui;
}

/** Applies to every web contents the app ever creates. */
export function lockDownWebContents(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event, url) => {
      if (!isAppUrl(url)) event.preventDefault();
    });
    contents.on('will-redirect', (event, url) => {
      if (!isAppUrl(url)) event.preventDefault();
    });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });
}
