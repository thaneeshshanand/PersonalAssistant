import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, dialog, Menu, nativeImage, powerMonitor, shell, Tray, type Session } from 'electron';
import { startCore, type CoreProcess } from './core-process';
import { EVENT_CHANNEL, forwardEvent, registerIpc } from './ipc';
import { showNotice } from './notifications';
import { rendererEntryUrl } from './origin';
import { KeychainSecretStore } from './secrets';
import { createUiSession, lockDownWebContents, registerAppScheme } from './security';

const APP_NAME = 'PersonalAssistant';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let core: CoreProcess | null = null;
let uiSession: Session | null = null;
let quitting = false;

app.setName(APP_NAME);

// Development and test runs keep their data apart from a real installation.
// The override is ignored in packaged builds.
if (!app.isPackaged) {
  const override = process.env['ASSISTANT_USER_DATA'];
  app.setPath('userData', override ?? join(app.getPath('appData'), `${APP_NAME}-dev`));
}

app.enableSandbox();
registerAppScheme();
lockDownWebContents();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('activate', showWindow);
  // The assistant keeps running in the menu bar when its window is closed.
  app.on('window-all-closed', () => {});
  app.on('before-quit', () => {
    quitting = true;
    core?.stop();
  });
  void app.whenReady().then(start);
}

function start(): void {
  const userData = app.getPath('userData');
  mkdirSync(userData, { recursive: true, mode: 0o700 });

  core = startCore({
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
    secrets: new KeychainSecretStore(join(userData, 'secrets.enc.json')),
    pickFolder,
    trashFile: (path) => shell.trashItem(path),
    notify: (notice) =>
      showNotice(notice, {
        open: (section) => {
          showWindow();
          mainWindow?.webContents.send(EVENT_CHANNEL, 'host.navigate', { section });
        },
        snoozeReminder: (id, minutes) => {
          void core?.peer.request('reminders.snooze', { id, minutes }).catch(() => {});
        },
      }),
    onEvent: (topic, payload) => {
      if (topic === 'agent.paused') refreshTrayMenu((payload as { paused?: unknown }).paused === true);
      forwardEvent(mainWindow, topic, payload);
    },
  });
  core.ready.then((status) => refreshTrayMenu(status.agent.paused)).catch(() => {});
  core.ready.catch((error: unknown) => console.error('[main] Core failed to start:', error));

  // After sleep, timers may have been frozen for hours: look for missed reminders at once.
  const wake = (): void => void core?.peer.request('system.wake', {}).catch(() => {});
  powerMonitor.on('resume', wake);
  powerMonitor.on('unlock-screen', wake);

  uiSession = createUiSession(join(__dirname, '../renderer'));
  registerIpc(() => mainWindow, core);
  createTray();
  showWindow();
}

/** A shorter scheduler interval for tests, when one is given and sensible. */
function testInterval(raw: string | undefined): number | null {
  const value = Number(raw);
  return raw !== undefined && Number.isInteger(value) && value >= 100 ? value : null;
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
  if (!uiSession) return;

  mainWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 880,
    minHeight: 560,
    show: false,
    title: 'Assistant',
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      session: uiSession,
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

  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('close', (event) => {
    // Closing the window hides it; Quit from the menu bar ends the app.
    if (!quitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  void mainWindow.loadURL(rendererEntryUrl());
}

function createTray(): void {
  // A text-only menu bar item for now; a proper template icon comes with packaging.
  tray = new Tray(nativeImage.createEmpty());
  tray.setToolTip('Assistant');
  refreshTrayMenu(false);
}

/** Rebuilds the menu bar menu so the Pause item reflects the current state. */
function refreshTrayMenu(paused: boolean): void {
  if (!tray) return;
  tray.setTitle(paused ? '✦ paused' : '✦');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Assistant', click: showWindow },
      {
        label: 'Pause Assistant',
        type: 'checkbox',
        checked: paused,
        // The kill switch: stops running work and blocks every tool until unchecked.
        click: (item) => {
          void core?.peer.request('agent.setPaused', { paused: item.checked }).catch(() => {});
        },
      },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
}
