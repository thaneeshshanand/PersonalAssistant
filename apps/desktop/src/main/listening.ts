import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  ipcMain,
  net,
  session,
  systemPreferences,
  type IpcMainEvent,
  type Session,
} from 'electron';
import { events, ListenState, RpcError, type ListenLanguage } from '@assistant/protocol';
import { APP_SCHEME } from './origin';

/**
 * The listening window (D-102): a second, hidden window that is the only thing
 * in the app ever granted the microphone, and only sound. It shows nothing,
 * loads one fixed page from the app's own files, has a session of its own,
 * reaches nothing outside the app and cannot navigate. Sound stays in it; it
 * hands back text, which is checked here before it reaches the chat window.
 *
 * It does not exist until listening is first started with Listen in the app
 * switched on, and it is closed again when that is switched off or after a
 * while unused, which also frees the memory the speech model takes.
 */

export const LISTEN_HOST = 'listen';
const LISTEN_ORIGIN = `${APP_SCHEME}://${LISTEN_HOST}`;
const LISTEN_URL = `${LISTEN_ORIGIN}/index.html`;
const LISTEN_PARTITION = 'assistant-listen';
const MODEL_PREFIX = '/speech-model/';
const IDLE_CLOSE_MS = 10 * 60_000;

// The chat window's policy, plus only what the speech model needs to run:
// compiling its WebAssembly and fetching the app's own files.
export const LISTEN_CSP = [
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
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.onnx': 'application/octet-stream',
};

export interface ModelManifest {
  files: Record<string, { size: number; sha256: string }>;
}

export interface Listening {
  start(language: ListenLanguage): Promise<ListenState>;
  stop(): ListenState;
  /** Closes the window and lets the model go. */
  close(): void;
}

export interface ListeningOptions {
  getChatWindow: () => BrowserWindow | null;
  /** Passes a host event to the chat window; it checks the shape again. */
  toChat: (topic: 'host.listen.heard' | 'host.listen.state', payload: unknown) => void;
  pageRoot: string;
  modelRoot: string;
  manifest: ModelManifest;
}

const OFF: ListenState = { state: 'off', problem: null };

export function createListening(options: ListeningOptions): Listening {
  // Tests cannot speak, so a build run from source can be given lines to
  // "hear" from a file instead of starting the model. They still go through
  // the same checks as real text. Packaged builds ignore this entirely.
  const standInFile = app.isPackaged ? undefined : process.env['ASSISTANT_E2E_LISTEN_FILE'];

  let ses: Session | null = null;
  let window: BrowserWindow | null = null;
  let loaded: Promise<void> | null = null;
  let modelChecked: Promise<boolean> | null = null;
  let current: ListenState = OFF;
  /** Text is taken only between a start and the page saying it has stopped. */
  let accepting = false;
  let idle: ReturnType<typeof setTimeout> | null = null;
  let watched: BrowserWindow | null = null;

  const report = (next: ListenState): void => {
    current = next;
    options.toChat('host.listen.state', next);
  };

  const isListeningPage = (event: IpcMainEvent): boolean =>
    window !== null &&
    !window.isDestroyed() &&
    event.sender === window.webContents &&
    event.senderFrame !== null &&
    event.senderFrame === window.webContents.mainFrame &&
    event.senderFrame.url === LISTEN_URL;

  const onHeard = (event: IpcMainEvent, text: unknown): void => {
    if (!isListeningPage(event) || !accepting) return;
    hear(text);
  };

  /** The one way text reaches the chat window: a string of message size, nothing else. */
  const hear = (text: unknown): void => {
    const parsed = events['host.listen.heard'].safeParse({ text });
    if (!parsed.success) return;
    options.toChat('host.listen.heard', parsed.data);
  };

  const onState = (event: IpcMainEvent, state: unknown): void => {
    if (!isListeningPage(event)) return;
    // Exactly the known fields, nothing extra.
    const parsed = ListenState.strict().safeParse(state);
    if (!parsed.success) return;
    if (parsed.data.state === 'off') {
      accepting = false;
      unwatch();
      scheduleIdleClose();
    }
    report(parsed.data);
  };

  ipcMain.on('listen:heard', onHeard);
  ipcMain.on('listen:state', onState);

  function listeningSession(): Session {
    if (ses) return ses;
    // In memory only, and apart from the chat window's session.
    const created = session.fromPartition(LISTEN_PARTITION);
    created.protocol.handle(APP_SCHEME, async (request) => {
      const url = new URL(request.url);
      if (url.host !== LISTEN_HOST) return new Response('Not found', { status: 404 });
      const path = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      let file: string | null;
      if (path.startsWith(MODEL_PREFIX)) {
        const name = path.slice(MODEL_PREFIX.length);
        // Only the files the manifest names, and only once all of them matched their hashes.
        file = Object.hasOwn(options.manifest.files, name) && (await checkModel()) ? join(options.modelRoot, name) : null;
      } else {
        file = within(options.pageRoot, path);
      }
      if (file === null) return new Response('Not found', { status: 404 });
      try {
        const response = await net.fetch(pathToFileURL(file).toString());
        if (!response.ok) return new Response('Not found', { status: 404 });
        const headers = new Headers();
        headers.set('Content-Type', TYPES[extension(file)] ?? 'application/octet-stream');
        headers.set('Content-Security-Policy', LISTEN_CSP);
        headers.set('X-Content-Type-Options', 'nosniff');
        return new Response(response.body, { status: 200, headers });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });
    // Nothing but the page's own files: no internet, no other part of the app.
    created.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !details.url.startsWith(`${LISTEN_ORIGIN}/`) });
    });
    // The microphone, sound only, for this page's top frame in the listening
    // window. Every other permission, and every other asker, is refused.
    created.setPermissionRequestHandler((contents, permission, callback, details) => {
      const media = details as { mediaTypes?: string[]; isMainFrame?: boolean; requestingUrl?: string };
      const allowed =
        window !== null &&
        !window.isDestroyed() &&
        contents === window.webContents &&
        permission === 'media' &&
        Array.isArray(media.mediaTypes) &&
        media.mediaTypes.length > 0 &&
        media.mediaTypes.every((type) => type === 'audio') &&
        media.isMainFrame === true &&
        media.requestingUrl === LISTEN_URL;
      callback(allowed);
    });
    created.setPermissionCheckHandler((contents, permission, origin, details) => {
      const media = details as { mediaType?: string; isMainFrame?: boolean };
      return (
        window !== null &&
        !window.isDestroyed() &&
        contents === window.webContents &&
        permission === 'media' &&
        media.mediaType === 'audio' &&
        media.isMainFrame === true &&
        origin === LISTEN_ORIGIN
      );
    });
    created.setDevicePermissionHandler(() => false);
    ses = created;
    return created;
  }

  function openWindow(): Promise<void> {
    if (window && !window.isDestroyed() && loaded) return loaded;
    const created = new BrowserWindow({
      show: false,
      width: 320,
      height: 200,
      skipTaskbar: true,
      webPreferences: {
        preload: join(__dirname, '../preload/listen.js'),
        session: listeningSession(),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        // Hidden, it would otherwise be slowed down while listening.
        backgroundThrottling: false,
        devTools: !app.isPackaged,
      },
    });
    // It never goes anywhere after its one page, not even elsewhere in the app.
    created.webContents.on('will-navigate', (event) => event.preventDefault());
    created.webContents.on('will-redirect', (event) => event.preventDefault());
    created.webContents.on('render-process-gone', () => {
      if (window === created) dropWindow();
    });
    created.on('closed', () => {
      if (window === created) dropWindow();
    });
    window = created;
    loaded = created.loadURL(LISTEN_URL).catch(() => {
      if (window === created) close();
      throw new RpcError('unavailable', 'Listening could not start.');
    });
    return loaded;
  }

  function dropWindow(): void {
    const wasOn = current.state !== 'off';
    window = null;
    loaded = null;
    accepting = false;
    unwatch();
    if (wasOn) report(OFF);
  }

  /** The speech model, file by file, against its pinned hashes. Checked once per run. */
  function checkModel(): Promise<boolean> {
    modelChecked ??= (async () => {
      try {
        for (const [name, expected] of Object.entries(options.manifest.files)) {
          const file = join(options.modelRoot, name);
          if (statSync(file).size !== expected.size) return false;
          if ((await sha256(file)) !== expected.sha256) return false;
        }
        return true;
      } catch {
        return false;
      }
    })();
    return modelChecked;
  }

  // Listening follows the chat window: hidden or left, it stops.
  function watch(chat: BrowserWindow): void {
    unwatch();
    watched = chat;
    chat.on('blur', stop);
    chat.on('hide', stop);
    chat.on('minimize', stop);
  }
  function unwatch(): void {
    if (watched && !watched.isDestroyed()) {
      watched.off('blur', stop);
      watched.off('hide', stop);
      watched.off('minimize', stop);
    }
    watched = null;
  }

  function scheduleIdleClose(): void {
    if (idle) clearTimeout(idle);
    idle = setTimeout(close, IDLE_CLOSE_MS);
  }

  async function start(language: ListenLanguage): Promise<ListenState> {
    const chat = options.getChatWindow();
    if (!chat || chat.isDestroyed() || !chat.isVisible() || !chat.isFocused()) {
      throw new RpcError('refused', 'Listening starts only while the assistant window is in front.');
    }
    if (idle) clearTimeout(idle);
    idle = null;
    if (current.state !== 'off') return current;

    if (standInFile === undefined) {
      if (!(await checkModel())) {
        report({ state: 'off', problem: 'model' });
        throw new RpcError(
          'unavailable',
          app.isPackaged
            ? 'The speech model that came with the app is missing or damaged. Reinstall the app.'
            : 'The speech model is missing or does not match its hashes. Run npm run speech:model.',
        );
      }
      // A build run from source with Chromium's stand-in microphone has no real
      // one to ask about. An installed build refuses that switch (startup-guard).
      const fakeMicrophone = !app.isPackaged && app.commandLine.hasSwitch('use-fake-device-for-media-stream');
      if (
        !fakeMicrophone &&
        process.platform === 'darwin' &&
        systemPreferences.getMediaAccessStatus('microphone') !== 'granted'
      ) {
        const allowed = await systemPreferences.askForMediaAccess('microphone');
        if (!allowed) {
          report({ state: 'off', problem: 'microphone' });
          throw new RpcError(
            'refused',
            'macOS has not allowed the assistant to use the microphone. Allow it in System Settings, Privacy & Security, Microphone.',
          );
        }
      }
    }

    await openWindow();
    // The window may have been left while the model was checked or macOS asked.
    if (!chat.isVisible() || !chat.isFocused() || !window || window.isDestroyed()) {
      throw new RpcError('refused', 'Listening starts only while the assistant window is in front.');
    }
    accepting = true;
    watch(chat);

    if (standInFile !== undefined) {
      report({ state: 'listening', problem: null });
      let lines: string[] = [];
      try {
        lines = readFileSync(standInFile, 'utf8').split('\n').filter((line) => line.trim() !== '');
        writeFileSync(standInFile, '');
      } catch {
        lines = [];
      }
      for (const line of lines) hear(line);
      return current;
    }

    report({ state: 'loading', problem: null });
    window.webContents.send('listen:command', { kind: 'start', language });
    return current;
  }

  function stop(): ListenState {
    unwatch();
    if (current.state === 'off') return current;
    if (standInFile !== undefined || !window || window.isDestroyed()) {
      accepting = false;
      report(OFF);
      scheduleIdleClose();
      return current;
    }
    // The page lets the microphone go at once, finishes what it had heard,
    // and then says it is off; text is taken until then.
    window.webContents.send('listen:command', { kind: 'stop' });
    return current;
  }

  function close(): void {
    if (idle) clearTimeout(idle);
    idle = null;
    const closing = window;
    dropWindow();
    if (closing && !closing.isDestroyed()) closing.destroy();
  }

  return { start, stop, close };
}

/** A path inside `root`, or null for one that tries to step outside it. */
function within(root: string, path: string): string | null {
  const file = normalize(join(root, path));
  return file.startsWith(root + sep) ? file : null;
}

function extension(file: string): string {
  const dot = file.lastIndexOf('.');
  return dot === -1 ? '' : file.slice(dot);
}

function sha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}
