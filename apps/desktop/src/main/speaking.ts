import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, ipcMain, type IpcMainEvent, type Session } from 'electron';
import { RpcError, SpeakPageState, type ModelVoice, type SpeakState } from '@assistant/protocol';
import { modelCheck, modelPageSession, type ModelManifest } from './model-page';
import { APP_SCHEME } from './origin';

/**
 * The speaking window (D-107): a third, hidden window that reads replies aloud
 * with the voice model that came with the app. It is given nothing: no
 * microphone, no network, no permission of any kind. It loads one fixed page
 * from the app's own files in a session of its own and cannot navigate.
 *
 * Reply text is model output, so it is untrusted; that is why this is not the
 * listening window, which holds the microphone. Text goes in, sound comes out
 * of the speakers, and the only thing that comes back is whether it is
 * speaking and whether its model failed.
 *
 * It does not exist until the natural voice is chosen and something is first
 * said, and it is closed again when the Mac voices are chosen, with the chat
 * window, or after a while unused, which frees the model's memory.
 */

export const SPEAK_HOST = 'speak';
const SPEAK_ORIGIN = `${APP_SCHEME}://${SPEAK_HOST}`;
const SPEAK_URL = `${SPEAK_ORIGIN}/index.html`;
const SPEAK_PARTITION = 'assistant-speak';
const MODEL_PREFIX = '/voice-model/';
const IDLE_CLOSE_MS = 10 * 60_000;
/** A test switch: when the stand-in is in use, this tells it that everything has been said. */
export const STAND_IN_FINISHED = 'assistant-e2e:speak-finished';

export interface Speaking {
  say(sentences: string[], voice: ModelVoice, rate: number): Promise<SpeakState>;
  stop(): SpeakState;
  /** Closes the window and lets the model go. */
  close(): void;
}

export interface SpeakingOptions {
  /** Passes a host event to the chat window; it checks the shape again. */
  toChat: (topic: 'host.speak.state', payload: SpeakState) => void;
  pageRoot: string;
  modelRoot: string;
  manifest: ModelManifest;
}

const SILENT: SpeakState = { speaking: false, problem: null };

export function createSpeaking(options: SpeakingOptions): Speaking {
  // Tests cannot hear, so a build run from source can be given a file to note
  // what it was asked to say instead. It stays "speaking" until a test says it
  // has finished. Packaged builds ignore this entirely.
  const standInFile = app.isPackaged ? undefined : process.env['ASSISTANT_E2E_SPEAK_FILE'];

  const checkModel = modelCheck(options.modelRoot, options.manifest);
  let ses: Session | null = null;
  let window: BrowserWindow | null = null;
  let loaded: Promise<void> | null = null;
  let current: SpeakState = SILENT;
  /** The number of the last command; the page's reports count only when they are about it. */
  let seq = 0;
  /** Bumped by stop and close, so a "say" still waiting for the window knows it was stopped. */
  let stops = 0;
  let idle: ReturnType<typeof setTimeout> | null = null;

  const report = (next: SpeakState): void => {
    if (next.speaking === current.speaking && next.problem === current.problem) return;
    current = next;
    options.toChat('host.speak.state', next);
  };

  const isSpeakingPage = (event: IpcMainEvent): boolean =>
    window !== null &&
    !window.isDestroyed() &&
    event.sender === window.webContents &&
    event.senderFrame !== null &&
    event.senderFrame === window.webContents.mainFrame &&
    event.senderFrame.url === SPEAK_URL;

  const onState = (event: IpcMainEvent, state: unknown): void => {
    if (!isSpeakingPage(event)) return;
    // Exactly the known fields, nothing extra.
    const parsed = SpeakPageState.safeParse(state);
    if (!parsed.success || parsed.data.seq !== seq) return;
    // Speaking is taken from "say", here; the page can only say it has finished.
    if (parsed.data.speaking) return;
    report({ speaking: false, problem: parsed.data.problem });
    scheduleIdleClose();
  };
  ipcMain.on('speak:state', onState);

  if (standInFile !== undefined) {
    process.on(STAND_IN_FINISHED as never, () => {
      report(SILENT);
      scheduleIdleClose();
    });
  }

  /** What the stand-in was asked to do, one line each, for tests to read. */
  function note(entry: object): void {
    if (standInFile === undefined) return;
    try {
      appendFileSync(standInFile, `${JSON.stringify(entry)}\n`);
    } catch {
      // A test that cannot be written to simply sees nothing.
    }
  }

  function speakingSession(): Session {
    if (ses) return ses;
    const created = modelPageSession({
      partition: SPEAK_PARTITION,
      host: SPEAK_HOST,
      pageRoot: options.pageRoot,
      modelPrefix: MODEL_PREFIX,
      modelRoot: options.modelRoot,
      manifest: options.manifest,
      checkModel,
    });
    // Nothing at all, to anyone: it makes sound without asking for anything.
    created.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    created.setPermissionCheckHandler(() => false);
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
        preload: join(__dirname, '../preload/speak.js'),
        session: speakingSession(),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        // Hidden, it would otherwise be slowed down, and its sound held back until a click it never gets.
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
        devTools: !app.isPackaged,
      },
    });
    // It never goes anywhere after its one page, not even elsewhere in the app.
    created.webContents.on('will-navigate', (event) => event.preventDefault());
    created.webContents.on('will-redirect', (event) => event.preventDefault());
    created.webContents.on('render-process-gone', () => {
      if (window === created) dropWindow({ speaking: false, problem: 'model' });
    });
    created.on('closed', () => {
      if (window === created) dropWindow(SILENT);
    });
    window = created;
    loaded = created.loadURL(SPEAK_URL).catch(() => {
      if (window === created) close();
      throw new RpcError('unavailable', 'The natural voice could not start.');
    });
    return loaded;
  }

  function dropWindow(after: SpeakState): void {
    window = null;
    loaded = null;
    report(after);
  }

  function scheduleIdleClose(): void {
    if (idle) clearTimeout(idle);
    idle = setTimeout(close, IDLE_CLOSE_MS);
  }

  async function say(sentences: string[], voice: ModelVoice, rate: number): Promise<SpeakState> {
    if (idle) clearTimeout(idle);
    idle = null;
    seq += 1;
    const mine = seq;
    const stopsBefore = stops;
    report({ speaking: true, problem: null });

    if (standInFile === undefined && !(await checkModel())) {
      if (stops === stopsBefore) report({ speaking: false, problem: 'model' });
      throw new RpcError(
        'unavailable',
        app.isPackaged
          ? 'The voice model that came with the app is missing or damaged. Reinstall the app.'
          : 'The voice model is missing or does not match its hashes. Run npm run speech:model.',
      );
    }
    try {
      await openWindow();
    } catch (error) {
      if (stops === stopsBefore) report({ speaking: false, problem: 'model' });
      throw error;
    }
    // Stopped while the window opened: nothing is said. Several sentences
    // waiting together are sent in the order they came.
    if (stops !== stopsBefore || !window || window.isDestroyed()) return current;
    if (standInFile !== undefined) {
      note({ voice, rate, sentences });
      return current;
    }
    window.webContents.send('speak:command', { kind: 'say', seq: mine, sentences, voice, rate });
    return current;
  }

  function stop(): SpeakState {
    // Anything the page reports from before this is now out of date.
    seq += 1;
    stops += 1;
    if (current.speaking) note({ stop: true });
    report(SILENT);
    if (window && !window.isDestroyed()) {
      window.webContents.send('speak:command', { kind: 'stop', seq });
      scheduleIdleClose();
    }
    return current;
  }

  function close(): void {
    if (idle) clearTimeout(idle);
    idle = null;
    seq += 1;
    stops += 1;
    const closing = window;
    dropWindow(SILENT);
    if (closing && !closing.isDestroyed()) closing.destroy();
  }

  return { say, stop, close };
}
