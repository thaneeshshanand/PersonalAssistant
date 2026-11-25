import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  app,
  BrowserWindow,
  ipcMain,
  systemPreferences,
  type IpcMainEvent,
  type Session,
} from 'electron';
import { events, ListenState, MESSAGE_LIMIT, RpcError, type ListenLanguage } from '@assistant/protocol';
import { matchWake } from '../listen/wake';
import { modelCheck, modelPageSession, type ModelManifest } from './model-page';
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
 *
 * Two things can own it. The chat, as before: listening only while the
 * window is in front, and what is heard goes into the message box. Or the
 * voice session, when always listening is on (D-112): it does not follow the
 * window, and what is heard goes to the session in the main process, which
 * decides what reaches the chat. In wake mode only what followed the wake
 * phrase is taken from the page (D-111).
 */

export const LISTEN_HOST = 'listen';
const LISTEN_ORIGIN = `${APP_SCHEME}://${LISTEN_HOST}`;
const LISTEN_URL = `${LISTEN_ORIGIN}/index.html`;
const LISTEN_PARTITION = 'assistant-listen';
const MODEL_PREFIX = '/speech-model/';
const WAKE_MODEL_PREFIX = '/wake-model/';
const IDLE_CLOSE_MS = 10 * 60_000;
const STAND_IN_POLL_MS = 100;

/** What the voice session asks for: wake mode with its phrase, or every stretch. */
export interface SessionListen {
  language: ListenLanguage;
  wake: { phrase: string } | null;
}

/** What the page hands back: text, and whether it followed the wake phrase. */
export interface Heard {
  text: string;
  woke: boolean;
}

export interface Listening {
  start(language: ListenLanguage): Promise<ListenState>;
  stop(): ListenState;
  /** Closes the window and lets the model go. */
  close(): void;
  /** Listening for the voice session (D-112), whether the window is in front or not. */
  startForSession(mode: SessionListen): Promise<void>;
  /** Stops the microphone for the session; the window and its models stay. */
  stopForSession(): void;
}

export interface ListeningOptions {
  getChatWindow: () => BrowserWindow | null;
  /** Passes a host event to the chat window; it checks the shape again. */
  toChat: (topic: 'host.listen.heard' | 'host.listen.state', payload: unknown) => void;
  /** What the session hears, already checked here. */
  toSession: (heard: Heard) => void;
  /** How listening is going while the session owns it. */
  toSessionState: (state: ListenState) => void;
  pageRoot: string;
  modelRoot: string;
  manifest: ModelManifest;
  wakeModelRoot: string;
  wakeManifest: ModelManifest;
  /**
   * The words the speech model is told to expect (D-115), asked for each time
   * listening starts and already checked by their shape. They go to the
   * listening page with the start command and nowhere else.
   */
  words: (language: ListenLanguage) => Promise<string[]>;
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
  const checkModel = modelCheck(options.modelRoot, options.manifest);
  const checkWakeModel = modelCheck(options.wakeModelRoot, options.wakeManifest);
  let current: ListenState = OFF;
  /** Text is taken only between a start and the page saying it has stopped. */
  let accepting = false;
  let idle: ReturnType<typeof setTimeout> | null = null;
  let watched: BrowserWindow | null = null;
  /** Who listening is for: the chat (as before) or the voice session. */
  let owner: 'chat' | 'session' | null = null;
  /** In wake mode, the phrase; text that does not follow it is never taken. */
  let wakePhrase: string | null = null;
  let standInPoll: ReturnType<typeof setInterval> | null = null;

  /** Listening starts without the words rather than not at all. */
  const expected = (language: ListenLanguage): Promise<string[]> => options.words(language).catch(() => []);

  const report = (next: ListenState): void => {
    current = next;
    if (owner === 'session') options.toSessionState(next);
    else options.toChat('host.listen.state', next);
  };

  const isListeningPage = (event: IpcMainEvent): boolean =>
    window !== null &&
    !window.isDestroyed() &&
    event.sender === window.webContents &&
    event.senderFrame !== null &&
    event.senderFrame === window.webContents.mainFrame &&
    event.senderFrame.url === LISTEN_URL;

  // Each message from the page is one string of message size, nothing else.
  const isText = (text: unknown): text is string => typeof text === 'string' && text.length <= MESSAGE_LIMIT;
  const onHeard = (event: IpcMainEvent, text: unknown): void => {
    if (!isListeningPage(event) || !accepting || !isText(text)) return;
    // In wake mode the page passes on only what followed the phrase, and ''
    // for the phrase alone (D-111). In every other mode, empty text is nothing.
    const wakeMode = owner === 'session' && wakePhrase !== null;
    if (!wakeMode && text === '') return;
    take({ text, woke: wakeMode });
  };

  /**
   * Where heard text goes. For the chat: only plain text, into the message box.
   * For the session: in wake mode only what followed the phrase, so nothing
   * else heard in the background leaves this file.
   */
  const take = (heard: Heard): void => {
    if (owner === 'session') {
      if (wakePhrase !== null && !heard.woke) return;
      if (wakePhrase === null && (heard.woke || heard.text === '')) return;
      options.toSession(heard);
      return;
    }
    if (owner === 'chat' && !heard.woke) hear(heard.text);
  };

  /** The one way text reaches the chat window from here: a string of message size, nothing else. */
  const hear = (text: unknown): void => {
    const parsed = events['host.listen.heard'].safeParse({ text, send: false });
    if (!parsed.success) return;
    options.toChat('host.listen.heard', parsed.data);
  };

  /** The stand-in, for the session: each line written to the file is heard as the page would hear it. */
  const standInLine = (line: string): void => {
    if (wakePhrase === null) {
      take({ text: line, woke: false });
      return;
    }
    const matched = matchWake(line, wakePhrase);
    if (matched) take({ text: matched.rest, woke: true });
  };
  const readStandIn = (): string[] => {
    if (standInFile === undefined) return [];
    try {
      const lines = readFileSync(standInFile, 'utf8').split('\n').filter((line) => line.trim() !== '');
      if (lines.length > 0) writeFileSync(standInFile, '');
      return lines;
    } catch {
      return [];
    }
  };
  const stopStandInPoll = (): void => {
    if (standInPoll) clearInterval(standInPoll);
    standInPoll = null;
  };

  const onState = (event: IpcMainEvent, state: unknown): void => {
    if (!isListeningPage(event)) return;
    // Exactly the known fields, nothing extra.
    const parsed = ListenState.strict().safeParse(state);
    if (!parsed.success) return;
    // For the session, only its own start and stop decide whether text is
    // taken: the "off" that ends one mode can arrive after the next has begun.
    if (parsed.data.state === 'off' && owner !== 'session') {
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
    const created = modelPageSession({
      partition: LISTEN_PARTITION,
      host: LISTEN_HOST,
      pageRoot: options.pageRoot,
      modelPrefix: MODEL_PREFIX,
      modelRoot: options.modelRoot,
      manifest: options.manifest,
      checkModel,
      more: [
        {
          modelPrefix: WAKE_MODEL_PREFIX,
          modelRoot: options.wakeModelRoot,
          manifest: options.wakeManifest,
          checkModel: checkWakeModel,
        },
      ],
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
    stopStandInPoll();
    if (wasOn) report(OFF);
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

  /** The model files and macOS's permission; throws when listening cannot go ahead. */
  async function ready(wake: boolean): Promise<void> {
    if (standInFile !== undefined) return;
    if (!(await checkModel()) || (wake && !(await checkWakeModel()))) {
      report({ state: 'off', problem: 'model' });
      throw new RpcError(
        'unavailable',
        app.isPackaged
          ? 'A speech model that came with the app is missing or damaged. Reinstall the app.'
          : 'A speech model is missing or does not match its hashes. Run npm run speech:model.',
      );
    }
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

  async function startForSession(mode: SessionListen): Promise<void> {
    if (owner === 'chat' && current.state !== 'off') stop();
    owner = 'session';
    wakePhrase = mode.wake?.phrase ?? null;
    if (idle) clearTimeout(idle);
    idle = null;
    if (current.state !== 'off' && accepting) {
      // Already listening for the session: a change of mode starts over.
      window?.webContents.send('listen:command', { kind: 'stop' });
    }
    await ready(mode.wake !== null);
    await openWindow();
    // Fetched before the check below, so that nothing waits between it and the start.
    const words = standInFile === undefined ? await expected(mode.language) : [];
    if (owner !== 'session' || !window || window.isDestroyed()) return;
    accepting = true;
    if (standInFile !== undefined) {
      report({ state: 'listening', problem: null });
      stopStandInPoll();
      standInPoll = setInterval(() => {
        if (owner !== 'session' || !accepting) return;
        for (const line of readStandIn()) standInLine(line);
      }, STAND_IN_POLL_MS);
      return;
    }
    report({ state: 'loading', problem: null });
    window.webContents.send('listen:command', { kind: 'start', language: mode.language, wake: mode.wake, words });
  }

  function stopForSession(): void {
    if (owner !== 'session') return;
    stopStandInPoll();
    accepting = false;
    if (current.state === 'off') return;
    if (standInFile !== undefined || !window || window.isDestroyed()) {
      report(OFF);
      return;
    }
    window.webContents.send('listen:command', { kind: 'stop' });
  }

  async function start(language: ListenLanguage): Promise<ListenState> {
    if (owner === 'session') {
      throw new RpcError('refused', 'Always listening is on; the assistant is already listening.');
    }
    const chat = options.getChatWindow();
    if (!chat || chat.isDestroyed() || !chat.isVisible() || !chat.isFocused()) {
      throw new RpcError('refused', 'Listening starts only while the assistant window is in front.');
    }
    if (idle) clearTimeout(idle);
    idle = null;
    if (current.state !== 'off') return current;
    owner = 'chat';
    wakePhrase = null;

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
    // Fetched before the check below, so that nothing waits between it and the start.
    const words = standInFile === undefined ? await expected(language) : [];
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
    window.webContents.send('listen:command', { kind: 'start', language, wake: null, words });
    return current;
  }

  function stop(): ListenState {
    unwatch();
    if (owner === 'session') return current;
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
    owner = null;
    wakePhrase = null;
    if (closing && !closing.isDestroyed()) closing.destroy();
  }

  return { start, stop, close, startForSession, stopForSession };
}
