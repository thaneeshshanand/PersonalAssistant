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
import { matchInterrupt, type InterruptOptions } from '../listen/interrupt';
import { matchWake } from '../listen/wake';
import { MODEL_PAGE_CSP, modelCheck, ownPageSession, type ModelManifest } from './model-page';
import { APP_SCHEME } from './origin';
import { devSwitch } from './dev-switches';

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
 *
 * In interrupt mode (D-124), which only the session can ask for (D-126), a
 * reply is being read aloud. Only a stretch that
 * begins with a stop word is taken, it is checked again here, and what goes
 * on from here is only that a stop was heard, never the words.
 */

export const LISTEN_HOST = 'listen';
const LISTEN_ORIGIN = `${APP_SCHEME}://${LISTEN_HOST}`;
const LISTEN_URL = `${LISTEN_ORIGIN}/index.html`;
const LISTEN_PARTITION = 'assistant-listen';
const MODEL_PREFIX = '/speech-model/';
const WAKE_MODEL_PREFIX = '/wake-model/';
const IDLE_CLOSE_MS = 10 * 60_000;
const STAND_IN_POLL_MS = 100;

/** What the voice session asks for: wake mode with its phrase, stop words only, or every stretch. */
export interface SessionListen {
  language: ListenLanguage;
  wake: { phrase: string } | null;
  /** Set while a reply is read: only a stop word or the wake phrase is heard. */
  interrupt?: InterruptOptions | null;
  /** A fixed word said alone is waited for, so a short one is kept (D-133). Changes only how sound is cut. */
  shortWords?: boolean;
  /** Dictation in English: a short stretch that could be "save" said alone is read a second time (D-135). Changes only how sound is spelled. */
  saveAgain?: boolean;
}

/** What the page hands back: text, and whether it followed the wake phrase. */
export interface Heard {
  text: string;
  woke: boolean;
  /** A stop word was heard while a reply was being read (D-124). The text is then empty. */
  stop?: true;
}

export interface Listening {
  /**
   * Listening by the microphone button: every stretch, into the message box,
   * or, for `dictate`, to the open note's draft (D-130). Either way it only
   * fills a box on screen.
   */
  start(language: ListenLanguage, purpose?: 'chat' | 'dictate'): Promise<ListenState>;
  stop(): ListenState;
  /** Stops listening if it is dictation by the button; the chat's own listening is left alone. */
  stopDictation(): void;
  /** Closes the window and lets the model go. */
  close(): void;
  /** Listening for the voice session (D-112), whether the window is in front or not. */
  startForSession(mode: SessionListen): Promise<void>;
  /** Stops the microphone for the session; the window and its models stay. */
  stopForSession(): void;
  /**
   * Dictation has ended (D-130): what the page is still reading from the
   * microphone was said for the note, and is dropped rather than taken as
   * having followed the wake phrase.
   */
  dropSessionTail(): void;
}

export interface ListeningOptions {
  getChatWindow: () => BrowserWindow | null;
  /** Passes a host event to the chat window; it checks the shape again. */
  toChat: (
    topic: 'host.listen.heard' | 'host.listen.state' | 'host.dictate.heard' | 'host.dictate.ended',
    payload: unknown,
  ) => void;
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
  const standInFile = devSwitch(app, 'ASSISTANT_E2E_LISTEN_FILE');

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
  /** For the chat as owner: where what is heard goes, the message box or the open note's draft. */
  let purpose: 'chat' | 'dictate' = 'chat';
  /** In wake mode, the phrase; text that does not follow it is never taken. */
  let wakePhrase: string | null = null;
  /** In interrupt mode, what counts as a stop; nothing else heard is taken. */
  let interrupting: InterruptOptions | null = null;
  let standInPoll: ReturnType<typeof setInterval> | null = null;
  /** Counts the session's starts and stops, so that one overtaken while it waited does nothing. */
  let sessionAsk = 0;
  /** The same for the chat's starts and stops. */
  let chatAsk = 0;
  /** A stop has been sent to the page for the chat and its "off" has not come back. */
  let stopSent = false;
  /**
   * The session took listening over while the microphone button was still
   * listening or stopping. Until the page says "off", what it hands back is
   * the tail of what the button heard: it is dropped, since in wake mode it
   * would otherwise count as having followed the wake phrase.
   */
  let chatTail = false;
  /**
   * The same for the session's own dictation: until the page says "off", what
   * it hands back was heard while dictating and is dropped.
   */
  let sessionTail = false;
  let sessionTailCap: ReturnType<typeof setTimeout> | null = null;
  const endSessionTail = (): void => {
    sessionTail = false;
    if (sessionTailCap) clearTimeout(sessionTailCap);
    sessionTailCap = null;
  };
  /** Starts waiting for that "off". While one waits the chat is not told of it, since listening goes straight on. */
  let afterOff: Array<() => void> = [];
  const isOff = (): boolean => current.state === 'off';
  const releaseWaiting = (): void => {
    const waiting = afterOff;
    afterOff = [];
    for (const resolve of waiting) resolve();
  };

  /** Listening starts without the words rather than not at all. */
  const expected = (language: ListenLanguage): Promise<string[]> => options.words(language).catch(() => []);

  const report = (next: ListenState): void => {
    const was = current;
    current = next;
    if (owner === 'session') {
      options.toSessionState(next);
      return;
    }
    options.toChat('host.listen.state', next);
    if (next.state === 'off' && was.state !== 'off' && purpose === 'dictate') {
      // The note's screen is told, so that it stops showing that it listens.
      purpose = 'chat';
      options.toChat('host.dictate.ended', { outcome: 'stopped' });
    }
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
    if (!isListeningPage(event) || !accepting || chatTail || sessionTail || !isText(text)) return;
    if (interrupting !== null) {
      // The page has matched already; what counts is decided here.
      if (matchInterrupt(text, interrupting)) stopHeard();
      return;
    }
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

  /** A stop word while a reply is read. Only that it was heard goes on, never the words. */
  const stopHeard = (): void => {
    if (owner === 'session') options.toSession({ text: '', woke: false, stop: true });
  };

  /** The one way text reaches the chat window from here: a string of message size, nothing else. */
  const hear = (text: unknown): void => {
    if (purpose === 'dictate') {
      const dictated = events['host.dictate.heard'].safeParse({ text });
      if (dictated.success) options.toChat('host.dictate.heard', dictated.data);
      return;
    }
    const parsed = events['host.listen.heard'].safeParse({ text, send: false, afterWake: false });
    if (!parsed.success) return;
    options.toChat('host.listen.heard', parsed.data);
  };

  /** The stand-in, for the session: each line written to the file is heard as the page would hear it. */
  const standInLine = (line: string): void => {
    if (interrupting !== null) {
      if (matchInterrupt(line, interrupting)) stopHeard();
      return;
    }
    if (owner === 'chat') {
      hear(line);
      return;
    }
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
    if (parsed.data.state === 'off') endSessionTail();
    if (parsed.data.state === 'off' && chatTail) {
      // The button's listening has ended on the page; what comes now is the session's.
      chatTail = false;
      stopSent = false;
    }
    // For the session, only its own start and stop decide whether text is
    // taken: the "off" that ends one mode can arrive after the next has begun.
    if (parsed.data.state === 'off' && owner !== 'session') {
      stopSent = false;
      accepting = false;
      if (afterOff.length > 0 && parsed.data.problem === null) {
        // One way of listening ends and another begins at once.
        current = parsed.data;
        releaseWaiting();
        return;
      }
      unwatch();
      scheduleIdleClose();
    }
    report(parsed.data);
  };

  ipcMain.on('listen:heard', onHeard);
  ipcMain.on('listen:state', onState);

  function listeningSession(): Session {
    if (ses) return ses;
    const created = ownPageSession({
      partition: LISTEN_PARTITION,
      host: LISTEN_HOST,
      pageRoot: options.pageRoot,
      csp: MODEL_PAGE_CSP,
      models: [
        { modelPrefix: MODEL_PREFIX, modelRoot: options.modelRoot, manifest: options.manifest, checkModel },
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
    stopSent = false;
    chatTail = false;
    endSessionTail();
    releaseWaiting();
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

  /** Until the page next says "off", what it hands back is dropped. */
  const startSessionTail = (): void => {
    sessionTail = true;
    // If the page never says "off", listening must not stay deaf.
    if (sessionTailCap) clearTimeout(sessionTailCap);
    sessionTailCap = setTimeout(endSessionTail, 30_000);
  };

  function dropSessionTail(): void {
    // The stand-in hands over whole lines and has no tail.
    if (owner !== 'session' || standInFile !== undefined || !accepting || isOff()) return;
    if (!window || window.isDestroyed()) return;
    startSessionTail();
  }

  async function startForSession(mode: SessionListen): Promise<void> {
    if (owner === 'chat' && purpose === 'dictate') {
      // Dictation by the button ends when the session takes the microphone.
      purpose = 'chat';
      options.toChat('host.dictate.ended', { outcome: 'stopped' });
    }
    if (owner === 'chat' && current.state !== 'off') {
      stop();
      // With a real page the stop is answered later, after it has read what it had heard.
      chatTail = !isOff();
    }
    owner = 'session';
    const ask = (sessionAsk += 1);
    const interrupt = mode.interrupt ?? null;
    interrupting = interrupt;
    wakePhrase = interrupt ? null : (mode.wake?.phrase ?? null);
    if (idle) clearTimeout(idle);
    idle = null;
    if (current.state !== 'off' && accepting && !chatTail) {
      // Already listening for the session: a change of mode starts over. Taken
      // over from the button, its stop has been sent already.
      window?.webContents.send('listen:command', { kind: 'stop' });
    }
    // Stop words are read by the wake model, as the wake phrase is.
    await ready(mode.wake !== null || interrupt !== null);
    await openWindow();
    // Fetched before the check below, so that nothing waits between it and the start.
    const words = standInFile === undefined ? await expected(mode.language) : [];
    // The session changes its mind often now that it listens during a reply:
    // a later start or stop made while this one waited wins.
    if (ask !== sessionAsk || owner !== 'session' || !window || window.isDestroyed()) return;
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
    window.webContents.send('listen:command', {
      kind: 'start',
      language: mode.language,
      wake: interrupt ? null : mode.wake,
      interrupt,
      words,
      shortWords: interrupt === null && mode.wake === null && mode.shortWords === true,
      saveAgain: interrupt === null && mode.wake === null && mode.saveAgain === true,
    });
  }

  function stopForSession(): void {
    if (owner !== 'session') return;
    sessionAsk += 1;
    stopStandInPoll();
    accepting = false;
    if (current.state === 'off') return;
    if (standInFile !== undefined || !window || window.isDestroyed()) {
      report(OFF);
      return;
    }
    window.webContents.send('listen:command', { kind: 'stop' });
    // What the page is still reading was heard before the microphone was
    // turned off. If listening starts again before the page has said "off",
    // it must not arrive as if heard in the new mode: in wake mode that would
    // be as if it had followed the wake phrase (D-134).
    startSessionTail();
  }

  /** The chat's stand-in while it listens: lines are taken as they are written. */
  const pollStandInForChat = (): void => {
    stopStandInPoll();
    standInPoll = setInterval(() => {
      if (owner !== 'chat' || !accepting) return;
      for (const line of readStandIn()) standInLine(line);
    }, STAND_IN_POLL_MS);
  };

  async function start(language: ListenLanguage, wanted: 'chat' | 'dictate' = 'chat'): Promise<ListenState> {
    if (owner === 'session') {
      throw new RpcError('refused', 'Always listening is on; the assistant is already listening.');
    }
    const chat = options.getChatWindow();
    if (!chat || chat.isDestroyed() || !chat.isVisible() || !chat.isFocused()) {
      throw new RpcError('refused', 'Listening starts only while the assistant window is in front.');
    }
    // One way of listening at a time: the page cannot turn what is being heard
    // for the message box into dictation, or the other way, by asking again.
    if (current.state !== 'off' && !stopSent && owner === 'chat' && purpose !== wanted) {
      throw new RpcError('refused', 'The microphone is already listening. Stop it first.');
    }
    purpose = wanted;
    if (idle) clearTimeout(idle);
    idle = null;
    if (current.state !== 'off' && !stopSent) return current;
    const ask = (chatAsk += 1);
    if (current.state !== 'off') {
      // Still stopping: the page finishes first, and its "off" is not the end of listening.
      if (!isOff()) await new Promise<void>((resolve) => afterOff.push(resolve));
      if (ask !== chatAsk) return current;
    }
    owner = 'chat';
    wakePhrase = null;
    // The chat never listens for stop words: that is the session's alone (D-126).
    interrupting = null;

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
    // Always listening was switched on while this one waited: the microphone
    // is the session's now, and a plain start here would be heard as if every
    // stretch had followed the wake phrase.
    if (owner !== 'chat') {
      throw new RpcError('refused', 'Always listening is on; the assistant is already listening.');
    }
    // Stopped while this one waited.
    if (ask !== chatAsk) return current;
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
      // And what is written while it listens is heard too, as a person goes on speaking.
      pollStandInForChat();
      return current;
    }

    report({ state: 'loading', problem: null });
    window.webContents.send('listen:command', { kind: 'start', language, wake: null, interrupt: null, words });
    return current;
  }

  function stop(): ListenState {
    unwatch();
    if (owner === 'session') return current;
    // A start still waiting is overtaken.
    chatAsk += 1;
    releaseWaiting();
    if (current.state === 'off' || stopSent) return current;
    if (standInFile !== undefined || !window || window.isDestroyed()) {
      stopStandInPoll();
      accepting = false;
      report(OFF);
      scheduleIdleClose();
      return current;
    }
    // The page lets the microphone go at once, finishes what it had heard,
    // and then says it is off; text is taken until then.
    stopSent = true;
    window.webContents.send('listen:command', { kind: 'stop' });
    return current;
  }

  function stopDictation(): void {
    if (owner !== 'session' && purpose === 'dictate') stop();
  }

  function close(): void {
    if (idle) clearTimeout(idle);
    idle = null;
    const closing = window;
    dropWindow();
    owner = null;
    wakePhrase = null;
    interrupting = null;
    if (closing && !closing.isDestroyed()) closing.destroy();
  }

  return { start, stop, stopDictation, close, startForSession, stopForSession, dropSessionTail };
}
