import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, ipcMain, nativeTheme, net, screen, session, type IpcMainEvent, type Session } from 'electron';
import { CARD_LIMIT, CardReport, type CardSound, type CardView } from '@assistant/protocol';
import type { Notice } from '@assistant/core';
import { within } from './model-page';
import { APP_SCHEME } from './origin';
import { PRODUCTION_CSP } from './security';
import { devSwitch } from './dev-switches';

/**
 * The reminder card (D-121): a small window of the app's own that sits on top
 * of other apps when a reminder or a birthday comes due, because a macOS
 * notification can be hidden or refused without the app ever learning of it.
 *
 * What it shows was written by a model, perhaps from something read in a file
 * or the calendar, so the page is treated as hostile like the chat window: no
 * Node, no network, no permission of any kind, one fixed page in a session of
 * its own, and no way to go anywhere else. Text goes in. All that comes back
 * is which button was pressed on which card, and that a sound has ended. A
 * card is known to the page only by a number given here, never by a
 * reminder's id, and a button counts only for a card that is on show.
 */

export const CARD_HOST = 'card';
const CARD_ORIGIN = `${APP_SCHEME}://${CARD_HOST}`;
const CARD_URL = `${CARD_ORIGIN}/index.html`;
const CARD_PARTITION = 'assistant-card';
const SNOOZE_MINUTES = 10;
/** Notices kept waiting behind the ones on show; beyond this the oldest go. */
const KEPT_LIMIT = 50;

const WIDTH = 360;
const EDGE = 16;
// These match .notice-page, .notice and .notice-more in the stylesheet.
const PAGE_PADDING = 8;
const CARD_HEIGHT = 124;
const CARD_GAP = 8;
const MORE_HEIGHT = 22;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
};

export interface ReminderCard {
  show(notice: Notice): void;
  /** The chime if wanted, then these sentences in one of the Mac's voices. Settles when heard, or when the card has gone. */
  sound(sound: { chime: boolean; say: string[]; voice: string | null; rate: number }): Promise<void>;
  /** Whether any card is still unanswered. */
  active(): boolean;
  /** Stops whatever the page is sounding. */
  silence(): void;
  close(): void;
}

export interface ReminderCardOptions {
  pageRoot: string;
  snoozeReminder(id: string, minutes: number): void;
  /** The last card has been answered. */
  onEmpty(): void;
}

interface Kept {
  key: string;
  notice: Notice;
}

export function createReminderCard(options: ReminderCardOptions): ReminderCard {
  // Tests cannot hear, so a build run from source can be given a file to note
  // what the card was asked to sound instead. Packaged builds ignore this entirely.
  const standInFile = devSwitch(app, 'ASSISTANT_E2E_CARD_FILE');

  let ses: Session | null = null;
  let window: BrowserWindow | null = null;
  let loaded: Promise<void> | null = null;
  let kept: Kept[] = [];
  let nextKey = 0;
  let seq = 0;
  let sounded: (() => void) | null = null;

  const shown = (): Kept[] => kept.slice(0, CARD_LIMIT);

  const isCardPage = (event: IpcMainEvent): boolean =>
    window !== null &&
    !window.isDestroyed() &&
    event.sender === window.webContents &&
    event.senderFrame !== null &&
    event.senderFrame === window.webContents.mainFrame &&
    event.senderFrame.url === CARD_URL;

  ipcMain.on('card:report', (event: IpcMainEvent, given: unknown) => {
    if (!isCardPage(event)) return;
    // Exactly the known fields, nothing extra.
    const report = CardReport.safeParse(given);
    if (!report.success) return;
    if (report.data.kind === 'sounded') {
      if (report.data.seq === seq) finishSound();
      return;
    }
    // Only a card that is on show can be answered: not one waiting behind, not one already gone.
    const key = report.data.key;
    const card = shown().find((item) => item.key === key);
    if (!card) return;
    kept = kept.filter((item) => item !== card);
    if (report.data.kind === 'snooze' && card.notice.about.kind === 'reminder') {
      options.snoozeReminder(card.notice.about.id, SNOOZE_MINUTES);
    }
    refresh();
  });

  function finishSound(): void {
    const done = sounded;
    sounded = null;
    done?.();
  }

  function cardSession(): Session {
    if (ses) return ses;
    // In memory only, and apart from every other window's session.
    const created = session.fromPartition(CARD_PARTITION);
    created.protocol.handle(APP_SCHEME, async (request) => {
      const url = new URL(request.url);
      if (url.host !== CARD_HOST) return new Response('Not found', { status: 404 });
      const path = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      const file = within(options.pageRoot, path);
      if (file === null) return new Response('Not found', { status: 404 });
      try {
        const response = await net.fetch(pathToFileURL(file).toString());
        if (!response.ok) return new Response('Not found', { status: 404 });
        const dot = file.lastIndexOf('.');
        const headers = new Headers();
        headers.set('Content-Type', TYPES[dot === -1 ? '' : file.slice(dot)] ?? 'application/octet-stream');
        headers.set('Content-Security-Policy', PRODUCTION_CSP);
        headers.set('X-Content-Type-Options', 'nosniff');
        return new Response(response.body, { status: 200, headers });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    });
    // Nothing but the page's own files: no internet, no other part of the app.
    created.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !details.url.startsWith(`${CARD_ORIGIN}/`) });
    });
    // Nothing at all, to anyone: it makes sound without asking for anything.
    created.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    created.setPermissionCheckHandler(() => false);
    created.setDevicePermissionHandler(() => false);
    ses = created;
    return created;
  }

  function height(): number {
    const cards = Math.min(kept.length, CARD_LIMIT);
    const more = kept.length > CARD_LIMIT ? MORE_HEIGHT : 0;
    return PAGE_PADDING * 2 + cards * CARD_HEIGHT + Math.max(0, cards - 1) * CARD_GAP + more;
  }

  function openWindow(): Promise<void> {
    if (window && !window.isDestroyed() && loaded) return loaded;
    const area = screen.getPrimaryDisplay().workArea;
    const created = new BrowserWindow({
      show: false,
      width: WIDTH,
      height: height(),
      x: area.x + area.width - WIDTH - EDGE,
      y: area.y + EDGE,
      // A panel takes clicks without bringing the app to the front, so what you were doing keeps the keyboard.
      type: 'panel',
      // And it never becomes the window the keyboard goes to, even when the app is brought forward:
      // listening in the chat ends when the chat is no longer that window.
      focusable: false,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      acceptFirstMouse: true,
      title: 'Reminder',
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#20302b' : '#fcfcfa',
      webPreferences: {
        preload: join(__dirname, '../preload/card.js'),
        session: cardSession(),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        // It is never the window in front, and its chime must not wait for a click.
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
        devTools: !app.isPackaged,
      },
    });
    created.setAlwaysOnTop(true, 'floating');
    // On every desktop and over a full-screen app, without the app's Dock icon changing.
    created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    // It never goes anywhere after its one page, not even elsewhere in the app.
    created.webContents.on('will-navigate', (event) => event.preventDefault());
    created.webContents.on('will-redirect', (event) => event.preventDefault());
    created.webContents.on('render-process-gone', () => {
      if (window === created) close();
    });
    created.on('closed', () => {
      if (window !== created) return;
      window = null;
      loaded = null;
      finishSound();
    });
    window = created;
    loaded = created.loadURL(CARD_URL).catch(() => {
      if (window === created) close();
    });
    return loaded;
  }

  /** Puts the page and the window in step with what is kept. */
  function refresh(): void {
    if (kept.length === 0) {
      close();
      options.onEmpty();
      return;
    }
    void openWindow().then(() => {
      if (!window || window.isDestroyed() || kept.length === 0) return;
      const view: CardView = {
        cards: shown().map(({ key, notice }) => ({
          key,
          title: notice.title,
          body: notice.body,
          snooze: notice.about.kind === 'reminder',
        })),
        more: Math.max(0, kept.length - CARD_LIMIT),
      };
      window.webContents.send('card:view', view);
      const bounds = window.getBounds();
      window.setBounds({ ...bounds, height: height() });
      // Shown without being made the window in front.
      if (!window.isVisible()) window.showInactive();
    });
  }

  function show(notice: Notice): void {
    nextKey += 1;
    kept.push({ key: String(nextKey), notice });
    if (kept.length > KEPT_LIMIT) kept = kept.slice(-KEPT_LIMIT);
    refresh();
  }

  async function sound(wanted: { chime: boolean; say: string[]; voice: string | null; rate: number }): Promise<void> {
    if (standInFile !== undefined) {
      try {
        appendFileSync(standInFile, `${JSON.stringify({ chime: wanted.chime, sentences: wanted.say })}\n`);
      } catch {
        // A test that cannot be written to simply sees nothing.
      }
      return;
    }
    if (kept.length === 0) return;
    await openWindow();
    if (!window || window.isDestroyed()) return;
    // An earlier sound that never reported is taken as over.
    finishSound();
    seq += 1;
    const command: CardSound = { seq, ...wanted };
    const heard = new Promise<void>((resolve) => {
      sounded = resolve;
    });
    window.webContents.send('card:sound', command);
    await heard;
  }

  function silence(): void {
    // The page has no "stop": its sound ends with the page.
    if (sounded === null) return;
    if (window && !window.isDestroyed() && kept.length > 0) {
      const closing = window;
      window = null;
      loaded = null;
      closing.destroy();
      finishSound();
      refresh();
      return;
    }
    finishSound();
  }

  function close(): void {
    const closing = window;
    window = null;
    loaded = null;
    if (closing && !closing.isDestroyed()) closing.destroy();
    finishSound();
  }

  return { show, sound, active: () => kept.length > 0, silence, close };
}
