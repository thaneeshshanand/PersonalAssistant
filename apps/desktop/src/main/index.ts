import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, Menu, nativeImage, Tray, type Session } from 'electron';
import { startCore, type CoreProcess } from './core-process';
import { forwardEvent, registerIpc } from './ipc';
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
    secrets: new KeychainSecretStore(join(userData, 'secrets.enc.json')),
    onEvent: (topic, payload) => forwardEvent(mainWindow, topic, payload),
  });
  core.ready.catch((error: unknown) => console.error('[main] Core failed to start:', error));

  uiSession = createUiSession(join(__dirname, '../renderer'));
  registerIpc(() => mainWindow, core);
  createTray();
  showWindow();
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
  tray.setTitle('✦');
  tray.setToolTip('Assistant');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Assistant', click: showWindow },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
}
