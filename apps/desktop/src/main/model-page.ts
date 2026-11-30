import { createHash } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { net, session, type Session } from 'electron';
import { APP_SCHEME } from './origin';

/**
 * What the app's hidden and small windows share: the listening window (D-102),
 * the speaking window (D-107) and the reminder card (D-121). Each is a page of
 * the app's own in an in-memory session of its own that serves only that page,
 * and for the first two the pinned files of a model shipped beside the code
 * archive, and cancels every other request. One copy, so they cannot drift
 * apart.
 */

// The chat window's policy, plus only what a model needs to run: compiling its
// WebAssembly and fetching the app's own files.
export const MODEL_PAGE_CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.onnx': 'application/octet-stream',
};

export interface ModelManifest {
  files: Record<string, { size: number; sha256: string }>;
}

/** The model, file by file, against its pinned hashes. Checked once per run, the first time it is asked. */
export function modelCheck(modelRoot: string, manifest: ModelManifest): () => Promise<boolean> {
  let checked: Promise<boolean> | null = null;
  return () => {
    checked ??= (async () => {
      try {
        for (const [name, expected] of Object.entries(manifest.files)) {
          const file = join(modelRoot, name);
          if (statSync(file).size !== expected.size) return false;
          if ((await sha256(file)) !== expected.sha256) return false;
        }
        return true;
      } catch {
        return false;
      }
    })();
    return checked;
  };
}

/** A model the page may read: its files appear under a prefix and are served only once all of them matched their hashes. */
export interface PageModel {
  /** Where the model's files appear to the page, such as `/speech-model/`. */
  modelPrefix: string;
  modelRoot: string;
  manifest: ModelManifest;
  checkModel: () => Promise<boolean>;
}

export interface OwnPageOptions {
  partition: string;
  /** The page's host under the app scheme, such as `listen` for `app://listen`. */
  host: string;
  pageRoot: string;
  /** The content policy sent with every file of the page. */
  csp: string;
  /** The models the page may read, each under its own prefix and checked on its own (D-111). None for a page that runs no model. */
  models: PageModel[];
}

/** The page's own session. Permissions are left to the caller, which must set all three handlers. */
export function ownPageSession(options: OwnPageOptions): Session {
  const origin = `${APP_SCHEME}://${options.host}`;
  // In memory only, and apart from the chat window's session and from each other's.
  const created = session.fromPartition(options.partition);
  created.protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== options.host) return new Response('Not found', { status: 404 });
    const path = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    let file: string | null;
    const model = options.models.find((candidate) => path.startsWith(candidate.modelPrefix));
    if (model) {
      const name = path.slice(model.modelPrefix.length);
      // Only the files the manifest names, and only once all of them matched their hashes.
      file = Object.hasOwn(model.manifest.files, name) && (await model.checkModel()) ? join(model.modelRoot, name) : null;
    } else {
      file = within(options.pageRoot, path);
    }
    if (file === null) return new Response('Not found', { status: 404 });
    try {
      const response = await net.fetch(pathToFileURL(file).toString());
      if (!response.ok) return new Response('Not found', { status: 404 });
      const headers = new Headers();
      headers.set('Content-Type', TYPES[extension(file)] ?? 'application/octet-stream');
      headers.set('Content-Security-Policy', options.csp);
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(response.body, { status: 200, headers });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
  // Nothing but the page's own files: no internet, no other part of the app.
  created.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !details.url.startsWith(`${origin}/`) });
  });
  return created;
}

/**
 * No permission of any kind, to anyone: the three handlers a session has,
 * all set to refuse. For a page that needs nothing, which is every page but
 * the listening one.
 */
export function refuseEveryPermission(target: Session): void {
  target.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  target.setPermissionCheckHandler(() => false);
  target.setDevicePermissionHandler(() => false);
}

/** A path inside `root`, or null for one that tries to step outside it. */
export function within(root: string, path: string): string | null {
  const file = normalize(join(root, path));
  return file.startsWith(root + sep) ? file : null;
}

function extension(file: string): string {
  const dot = file.lastIndexOf('.');
  return dot === -1 ? '' : file.slice(dot);
}

export function sha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}
