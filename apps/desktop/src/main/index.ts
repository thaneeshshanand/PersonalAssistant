import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeImage,
  nativeTheme,
  powerMonitor,
  shell,
  Tray,
  type Session,
} from 'electron';
import { applySavedAppearance, createHostHandler, openedAtLogin } from './host-settings';
import { EVENT_CHANNEL, forwardEvent, registerIpc } from './ipc';
import { createListening, type Listening } from './listening';
import { createSpeaking, type Speaking } from './speaking';
import { installApplicationMenu } from './menu';
import { showNotice } from './notifications';
import { rendererEntryUrl } from './origin';
import { KeychainSecretStore } from './secrets';
import { createUiSession, lockDownWebContents, registerAppScheme } from './security';
import { runSelfTest } from './self-test';
import { FORBIDDEN_SWITCHES, forbiddenSwitch, hasSwitch, switchValue } from './startup-guard';
import { superviseCore, type CoreSupervisor } from './supervisor';
import { TRAY_ICON_1X, TRAY_ICON_2X } from './tray-icon';
import speechModel from '../../speech-model.json';
import voiceModel from '../../voice-model.json';

const APP_NAME = 'PersonalAssistant';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let supervisor: CoreSupervisor | null = null;
let uiSession: Session | null = null;
let listening: Listening | null = null;
let speaking: Speaking | null = null;
let quitting = false;

// `--self-test` checks a built app and quits; `--self-test=live` also asks the model one question.
const selfTest = hasSwitch(process.argv, 'self-test');
const selfTestLive = switchValue(process.argv, 'self-test') === 'live';

app.setName(APP_NAME);

// An installed build will not run with a debugger attached, extra code loaded
// or its sandbox weakened. Fuses already disable most of these at build time;
// this covers the ones only Chromium reads.
if (app.isPackaged) {
  const refused =
    forbiddenSwitch(process.argv, { selfTest }) ??
    FORBIDDEN_SWITCHES.find((name) => app.commandLine.hasSwitch(name)) ??
    null;
  if (refused !== null) {
    console.error(`Assistant does not start with --${refused}.`);
    process.exit(1);
  }
}

// Development and test runs keep their data apart from a real installation.
// The override is ignored in packaged builds.
if (!app.isPackaged) {
  const override = process.env['ASSISTANT_USER_DATA'];
  app.setPath('userData', override ?? join(app.getPath('appData'), `${APP_NAME}-dev`));
}

// A self-test must never run against real data: it needs a folder of its own.
if (selfTest && !isSelfTestFolder(app.getPath('userData'))) {
  console.error('--self-test needs --user-data-dir=<an empty folder> so that it leaves real data alone.');
  process.exit(2);
}

// The speech check plays a recording to the listening window as its
// microphone (npm run speech:check). Chromium's audio service cannot read that
// file from inside its sandbox, and the test driver sets its own list of
// switched-off features, so the audio sandbox is added to that list here.
// Only when running from source with a recording named: an installed app
// refuses that switch (startup-guard).
if (!app.isPackaged && app.commandLine.hasSwitch('use-file-for-fake-audio-capture')) {
  const off = app.commandLine.getSwitchValue('disable-features');
  app.commandLine.appendSwitch('disable-features', [off, 'AudioServiceSandbox'].filter(Boolean).join(','));
}

app.enableSandbox();
registerAppScheme();
lockDownWebContents();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  app.on('activate', () => showWindow());
  // The assistant keeps running in the menu bar when its window is closed.
  app.on('window-all-closed', () => {});
  app.on('before-quit', () => {
    quitting = true;
    listening?.close();
    speaking?.close();
    supervisor?.stop();
  });
  void app.whenReady().then(start);
}

/** Sends a request to whichever core is running. Failures are the caller's to ignore or not. */
function askCore(method: string, params: unknown): Promise<unknown> {
  return supervisor ? supervisor.current().peer.request(method, params) : Promise.reject(new Error('No core'));
}

function start(): void {
  const userData = app.getPath('userData');
  mkdirSync(userData, { recursive: true, mode: 0o700 });
  const secretsFile = join(userData, 'secrets.enc.json');
  // The look chosen in Settings, put on before any window opens.
  const preferencesFile = join(userData, 'preferences.json');
  applySavedAppearance(preferencesFile);

  supervisor = superviseCore({
    entry: join(__dirname, 'core.js'),
    dataDir: join(userData, 'core'),
    appVersion: app.getVersion(),
    // The scripted test engine can only be selected in an unpackaged build.
    engine: !app.isPackaged && process.env['ASSISTANT_ENGINE'] === 'fake' ? 'fake' : 'claude',
    // The agent can never be given this app's data or its program files. In
    // development that means the whole repository, so it cannot edit its own code.
    protectedDirs: [userData, app.isPackaged ? process.resourcesPath : join(app.getAppPath(), '..', '..')],
    home: app.isPackaged ? null : (process.env['ASSISTANT_E2E_HOME'] ?? null),
    schedulerIntervalMs: app.isPackaged ? null : testInterval(process.env['ASSISTANT_E2E_TICK_MS']),
    // An installed app carries its own copy of the Claude engine, outside the code archive.
    claudeExecutable: app.isPackaged ? join(process.resourcesPath, 'claude-engine', 'claude') : null,
    // Tests talk to a stand-in for Google. An installed build only ever talks to Google itself.
    googleBaseUrl: app.isPackaged ? null : (process.env['ASSISTANT_E2E_GOOGLE_URL'] ?? null),
    // Likewise for the model providers: an installed build only ever talks to the real ones.
    providerBaseUrl: app.isPackaged ? null : (process.env['ASSISTANT_E2E_PROVIDER_URL'] ?? null),
    openSignInPage,
    secrets: new KeychainSecretStore(secretsFile),
    pickFolder,
    trashFile: (path) => shell.trashItem(path),
    notify: (notice) =>
      showNotice(notice, {
        open: (section) => {
          showWindow();
          mainWindow?.webContents.send(EVENT_CHANNEL, 'host.navigate', { section });
        },
        snoozeReminder: (id, minutes) => {
          void askCore('reminders.snooze', { id, minutes }).catch(() => {});
        },
      }),
    onEvent: (topic, payload) => {
      if (topic === 'agent.paused') {
        const paused = (payload as { paused?: unknown }).paused === true;
        refreshTrayMenu(paused);
        // Pausing stops listening and speaking too, whatever the window is doing.
        if (paused) {
          listening?.stop();
          speaking?.stop();
        }
      }
      // Sent each time a core comes up, including after a restart.
      if (topic === 'core.ready') {
        refreshTrayMenu((payload as { agent?: { paused?: unknown } }).agent?.paused === true);
      }
      forwardEvent(mainWindow, topic, payload);
    },
  });
  supervisor
    .current()
    .ready.catch((error: unknown) => console.error('[main] Core failed to start:', error));

  uiSession = createUiSession(join(__dirname, '../renderer'));
  listening = createListening({
    getChatWindow: () => mainWindow,
    toChat: (topic, payload) => forwardEvent(mainWindow, topic, payload),
    pageRoot: join(__dirname, '../listen'),
    // Shipped beside the code archive; when running from source, fetched by npm run speech:model.
    modelRoot: app.isPackaged
      ? join(process.resourcesPath, 'speech-model')
      : join(app.getAppPath(), 'resources', 'speech-model'),
    manifest: speechModel,
  });
  speaking = createSpeaking({
    toChat: (topic, payload) => forwardEvent(mainWindow, topic, payload),
    pageRoot: join(__dirname, '../speak'),
    // Shipped beside the code archive; when running from source, fetched by npm run speech:model.
    modelRoot: app.isPackaged
      ? join(process.resourcesPath, 'voice-model')
      : (testVoiceModelDir() ?? join(app.getAppPath(), 'resources', 'voice-model')),
    manifest: voiceModel,
  });
  registerIpc(
    () => mainWindow,
    () => supervisor!.current(),
    createHostHandler({ preferencesFile, listening, speaking }),
  );

  if (selfTest) {
    void runSelfTest({
      live: selfTestLive,
      core: supervisor.current(),
      userData,
      secretsFile,
      openHiddenWindow: () => openWindow(false),
    })
      .catch((error: unknown) => {
        console.error('[self-test]', error);
        return 1;
      })
      .then((code) => {
        supervisor?.stop();
        app.exit(code);
      });
    return;
  }

  // After sleep, timers may have been frozen for hours: look for missed reminders at once.
  const wake = (): void => void askCore('system.wake', {}).catch(() => {});
  powerMonitor.on('resume', wake);
  powerMonitor.on('unlock-screen', wake);

  installApplicationMenu({ open: () => showWindow() });
  createTray();
  // Started by macOS at login, the assistant waits in the menu bar until wanted.
  if (!openedAtLogin()) showWindow();
}

/** Tests point the voice model at an empty folder to see the app manage without it. Source runs only. */
function testVoiceModelDir(): string | null {
  const dir = process.env['ASSISTANT_E2E_VOICE_MODEL_DIR'];
  return dir !== undefined && dir !== '' ? dir : null;
}

/** A shorter scheduler interval for tests, when one is given and sensible. */
function testInterval(raw: string | undefined): number | null {
  const value = Number(raw);
  return raw !== undefined && Number.isInteger(value) && value >= 100 ? value : null;
}

/** True when the data folder in use is the one named on the command line. */
function isSelfTestFolder(userData: string): boolean {
  const named = switchValue(process.argv, 'user-data-dir');
  if (named === null || named === '') return false;
  const real = (path: string): string => {
    try {
      return realpathSync(path);
    } catch {
      return resolve(path);
    }
  };
  return real(named) === real(userData);
}

/**
 * Opens Google's sign-in page in the user's own browser. This is the only
 * address the app ever hands to the browser; anything else is refused here,
 * whatever asked for it.
 */
async function openSignInPage(url: string): Promise<void> {
  // Tests cannot drive the real browser, so an unpackaged build can note the
  // address in a file instead. Packaged builds ignore this entirely.
  const recordTo = app.isPackaged ? undefined : process.env['ASSISTANT_E2E_BROWSER_FILE'];
  if (recordTo !== undefined) {
    writeFileSync(recordTo, url);
    return;
  }
  const target = new URL(url);
  const isGoogleSignIn =
    target.protocol === 'https:' &&
    target.host === 'accounts.google.com' &&
    target.pathname === '/o/oauth2/v2/auth' &&
    target.username === '' &&
    target.password === '';
  if (!isGoogleSignIn) throw new Error('Refusing to open an address that is not the Google sign-in page.');
  await shell.openExternal(target.toString());
}

/**
 * The system folder chooser. This is the only way a folder path ever reaches
 * the core: neither the page nor the model can supply one.
 */
async function pickFolder(request: { title: string; startIn: string | null }): Promise<string | null> {
  // Tests cannot click a native dialog, so an unpackaged build can read the
  // answer from a file the test controls. Packaged builds ignore this entirely.
  const answerFile = app.isPackaged ? undefined : process.env['ASSISTANT_E2E_PICK_FILE'];
  if (answerFile !== undefined) {
    const answer = readFileSync(answerFile, 'utf8').trim();
    return answer === '' ? null : answer;
  }

  showWindow();
  const options: Electron.OpenDialogOptions = {
    title: request.title,
    message: request.title,
    buttonLabel: 'Share Folder',
    properties: ['openDirectory', 'createDirectory'],
    ...(request.startIn === null ? {} : { defaultPath: request.startIn }),
  };
  const result = mainWindow
    ? await dialog.showOpenDialog(mainWindow, options)
    : await dialog.showOpenDialog(options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

function showWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  if (uiSession) openWindow(true);
}

/**
 * The colour of the page itself, so that nothing else shows through while the
 * window is being resized: the whiteboard in light mode, the chalkboard in dark.
 * These match --color-canvas in the renderer's stylesheet. A look chosen in
 * Settings counts here too, not only the system's.
 */
function windowBackground(): string {
  return nativeTheme.shouldUseDarkColors ? '#20302b' : '#fcfcfa';
}

/** Creates the app window. `visible` is false only for the self-test. */
function openWindow(visible: boolean): BrowserWindow {
  const window = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 880,
    minHeight: 560,
    show: false,
    title: 'Assistant',
    titleBarStyle: 'hiddenInset',
    backgroundColor: windowBackground(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      session: uiSession!,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      devTools: !app.isPackaged,
    },
  });
  mainWindow = window;

  if (visible) window.once('ready-to-show', () => window.show());
  // Keep the colour behind the page in step when macOS switches between light
  // and dark, or another look is chosen in Settings.
  const followTheme = (): void => window.setBackgroundColor(windowBackground());
  nativeTheme.on('updated', followTheme);
  window.once('closed', () => nativeTheme.off('updated', followTheme));
  window.on('close', (event) => {
    // Closing the window hides it; Quit from the menu bar ends the app.
    if (!quitting) {
      event.preventDefault();
      window.hide();
    }
  });
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
    speaking?.close();
  });
  // The page that asked for the speech is gone or starting over, so nothing it asked for is still wanted.
  window.webContents.on('did-start-loading', () => speaking?.stop());
  window.webContents.on('render-process-gone', () => speaking?.stop());

  void window.loadURL(rendererEntryUrl());
  return window;
}

function createTray(): void {
  // A template image: macOS draws it in whatever colour suits the menu bar.
  const icon = nativeImage.createFromBuffer(Buffer.from(TRAY_ICON_1X, 'base64'), { scaleFactor: 1 });
  icon.addRepresentation({ scaleFactor: 2, buffer: Buffer.from(TRAY_ICON_2X, 'base64') });
  icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip('Assistant');
  refreshTrayMenu(false);
}

/** Rebuilds the menu bar menu so the Pause item reflects the current state. */
function refreshTrayMenu(paused: boolean): void {
  if (!tray) return;
  tray.setTitle(paused ? 'paused' : '');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Assistant', click: () => showWindow() },
      {
        label: 'Pause Assistant',
        type: 'checkbox',
        checked: paused,
        // The kill switch: stops running work and blocks every tool until unchecked.
        click: (item) => {
          void askCore('agent.setPaused', { paused: item.checked }).catch(() => {});
        },
      },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
}
