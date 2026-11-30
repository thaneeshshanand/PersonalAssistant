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
import { events, type HostSettings, type VoiceState } from '@assistant/protocol';
import { applySavedAppearance, createHostHandler, openedAtLogin, readSettings } from './host-settings';
import { EVENT_CHANNEL, forwardEvent, registerIpc } from './ipc';
import { createListening, type Listening } from './listening';
import { expectedWords } from './listen-words';
import { createSpeaking, type Speaking } from './speaking';
import { loadPreferences, savePreferences } from './preferences';
import { VoiceSession } from './voice-session';
import { installApplicationMenu } from './menu';
import { showNotice } from './notifications';
import { ReminderAlerts } from './reminder-alerts';
import { createReminderCard, type ReminderCard } from './reminder-card';
import { rendererEntryUrl } from './origin';
import { KeychainSecretStore } from './secrets';
import { createUiSession, lockDownWebContents, registerAppScheme } from './security';
import { runSelfTest } from './self-test';
import { FORBIDDEN_SWITCHES, forbiddenSwitch, hasSwitch, switchValue } from './startup-guard';
import { superviseCore, type CoreSupervisor } from './supervisor';
import { TRAY_ICON_1X, TRAY_ICON_2X } from './tray-icon';
import speechModel from '../../speech-model.json';
import voiceModel from '../../voice-model.json';
import wakeModel from '../../wake-model.json';

const APP_NAME = 'PersonalAssistant';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let supervisor: CoreSupervisor | null = null;
let uiSession: Session | null = null;
let listening: Listening | null = null;
let speaking: Speaking | null = null;
let voice: VoiceSession | null = null;
let card: ReminderCard | null = null;
let alerts: ReminderAlerts | null = null;
/** Set while the natural voice is reading a reminder; called when it has finished. */
let alertVoiceDone: (() => void) | null = null;
/** What the voice session listens for, from the saved settings. */
let voiceSettings: { phrase: string; language: HostSettings['listenLanguage']; words: string; interruptible: boolean } | null = null;
let voiceShown: VoiceState['state'] = 'off';
/**
 * Dictation in always listening was started by the note's button, not by a
 * fixed word: it follows the window, as the microphone button does (D-130).
 */
let dictationByButton = false;
let paused = false;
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
    voice?.disable();
    listening?.close();
    speaking?.close();
    alerts?.stop();
    card?.close();
    supervisor?.stop();
  });
  void app.whenReady().then(start);
}

/** Sends a request to whichever core is running. Failures are the caller's to ignore or not. */
function askCore(method: string, params: unknown): Promise<unknown> {
  return supervisor ? supervisor.current().peer.request(method, params) : Promise.reject(new Error('No core'));
}

/** How long listening waits for the birthdays list before starting without it. */
const BIRTHDAY_NAMES_WAIT_MS = 1000;

/**
 * The names on the birthdays list, for the speech model to expect (D-115).
 * Each is checked by its shape before it is used; none at all if the core is
 * slow, locked or away.
 */
function birthdayNames(): Promise<unknown[]> {
  const asked = askCore('birthdays.list', {}).then(
    (reply) => {
      const list = (reply as { birthdays?: unknown } | null)?.birthdays;
      return Array.isArray(list) ? list.map((each: unknown) => (each as { name?: unknown } | null)?.name) : [];
    },
    () => [],
  );
  const waited = new Promise<unknown[]>((resolve) => setTimeout(() => resolve([]), BIRTHDAY_NAMES_WAIT_MS));
  return Promise.race([asked, waited]);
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
    notify: (notice) => {
      showNotice(notice, {
        open: (section) => {
          showWindow();
          mainWindow?.webContents.send(EVENT_CHANNEL, 'host.navigate', { section });
        },
        snoozeReminder,
      });
      // macOS may hide or refuse a notification, so what must not be missed
      // also gets the app's own card and a chime; a reminder is read aloud (D-121, D-122).
      if (notice.about.kind === 'reminder' || notice.about.kind === 'birthday') {
        card?.show(notice);
        alerts?.ring(notice.about.kind === 'reminder' ? notice.body : null);
      }
    },
    onEvent: (topic, payload) => {
      if (topic === 'agent.paused') {
        paused = (payload as { paused?: unknown }).paused === true;
        refreshTrayMenu();
        // Pausing stops listening and speaking too, whatever the window is doing.
        voice?.setPaused(paused);
        if (paused) {
          listening?.stop();
          speaking?.stop();
        }
      }
      // Sent each time a core comes up, including after a restart.
      if (topic === 'core.ready') {
        paused = (payload as { agent?: { paused?: unknown } }).agent?.paused === true;
        voice?.setPaused(paused);
        refreshTrayMenu();
        // A core that has just started has approve by voice off until told (D-137).
        tellCoreApproval(readSettings(preferencesFile).approveByVoice);
      }
      // The page has each event before the voice session acts on it, so a
      // request it is told to read out is already on its list (D-113).
      forwardEvent(mainWindow, topic, payload);
      if (voice) followForVoice(voice, topic, payload);
    },
  });
  card = createReminderCard({
    pageRoot: join(__dirname, '../card'),
    snoozeReminder,
    onEmpty: () => alerts?.stop(),
  });
  alerts = new ReminderAlerts({
    quiet: () => voice?.quiet ?? true,
    hush: (on) => {
      // Listening started from the chat ends; the voice session keeps its own microphone off meanwhile.
      if (on) listening?.stop();
      voice?.speaking('alert', on);
    },
    sound: (say) => soundAlert(say, readSettings(preferencesFile)),
    silence: () => {
      card?.silence();
      if (alertVoiceDone !== null) speaking?.stop();
    },
    mayRead: () => !paused && readSettings(preferencesFile).readReminders,
  });
  supervisor
    .current()
    .ready.catch((error: unknown) => console.error('[main] Core failed to start:', error));

  uiSession = createUiSession(join(__dirname, '../renderer'));
  listening = createListening({
    getChatWindow: () => mainWindow,
    toChat: (topic, payload) => forwardEvent(mainWindow, topic, payload),
    toSession: (heard) => voice?.heard(heard),
    toSessionState: (state) => {
      if (state.problem !== null) console.error(`[main] Always listening stopped: ${state.problem}`);
      // Only whether speech is under way, so the wait for a request is not ended mid-sentence (D-134).
      voice?.hearing(state.state === 'hearing');
    },
    words: async (language) => expectedWords(readSettings(preferencesFile).listenWords, await birthdayNames(), language),
    pageRoot: join(__dirname, '../listen'),
    // Shipped beside the code archive; when running from source, fetched by npm run speech:model.
    modelRoot: app.isPackaged
      ? join(process.resourcesPath, 'speech-model')
      : join(app.getAppPath(), 'resources', 'speech-model'),
    manifest: speechModel,
    wakeModelRoot: app.isPackaged
      ? join(process.resourcesPath, 'wake-model')
      : join(app.getAppPath(), 'resources', 'wake-model'),
    wakeManifest: wakeModel,
  });
  speaking = createSpeaking({
    toChat: (topic, payload) => {
      // The natural voice is heard by the microphone too: the session keeps it off meanwhile.
      voice?.speaking('voice', payload.speaking);
      forwardEvent(mainWindow, topic, payload);
      if (!payload.speaking) {
        const done = alertVoiceDone;
        alertVoiceDone = null;
        done?.();
      }
    },
    pageRoot: join(__dirname, '../speak'),
    // Shipped beside the code archive; when running from source, fetched by npm run speech:model.
    modelRoot: app.isPackaged
      ? join(process.resourcesPath, 'voice-model')
      : (testVoiceModelDir() ?? join(app.getAppPath(), 'resources', 'voice-model')),
    manifest: voiceModel,
  });
  voice = createVoiceSession();
  registerIpc(
    () => mainWindow,
    () => supervisor!.current(),
    createHostHandler({
      preferencesFile,
      listening,
      speaking,
      confirmAlwaysListen,
      confirmApproveByVoice,
      onSpeechChanged: (settings) => followSettings(settings),
      onPageSpeaking: (on) => voice?.speaking('page', on),
      onReadOut: (id) => voice?.readOut(id),
      dictation: {
        start: () => {
          const began = voice?.dictate() ?? false;
          if (began) dictationByButton = true;
          return began;
        },
        stop: () => voice?.endDictation(),
        started: () => forwardEvent(mainWindow, 'host.dictate.started', {}),
        inFront: () => mainWindow !== null && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused(),
        failed: () => forwardEvent(mainWindow, 'host.dictate.ended', { outcome: 'stopped' }),
      },
    }),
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
  const settings = readSettings(preferencesFile);
  // Started by macOS at login, the assistant waits in the menu bar until wanted.
  // With always listening on, its chat is loaded but hidden, ready to take a request.
  if (!openedAtLogin()) showWindow();
  else if (settings.alwaysListen && uiSession) openWindow(false);
  followSettings(settings);

  /** Stop listening, from the menu bar: always listening is switched off, as in Settings. */
  stopListening = () => {
    try {
      // Approve by voice goes off with it (D-137); it is written only where it had been saved on.
      const approveOff = loadPreferences(preferencesFile).approveByVoice === true ? { approveByVoice: false } : {};
      savePreferences(preferencesFile, { alwaysListen: false, ...approveOff });
    } catch {
      // Not saved: it still stops now, and asks again at the next start.
    }
    followSettings(readSettings(preferencesFile));
  };
}

let stopListening: (() => void) | null = null;

function snoozeReminder(id: string, minutes: number): void {
  void askCore('reminders.snooze', { id, minutes }).catch(() => {});
}

/**
 * The sound of a due reminder: the chime from its card, then its words in the
 * saved voice (D-122). The Mac's voices speak in the card's own page; the
 * natural voice speaks in the speaking window, as for a reply.
 */
async function soundAlert(say: string[], settings: HostSettings): Promise<void> {
  if (!card) return;
  const mac = { say, voice: settings.voice, rate: settings.speechRate };
  if (say.length === 0 || settings.speaker !== 'model' || !speaking) {
    await card.sound({ chime: true, ...mac });
    return;
  }
  await card.sound({ chime: true, say: [], voice: null, rate: 1 });
  // Answered during the chime: nothing more is wanted.
  if (!card.active()) return;
  try {
    const finished = new Promise<void>((resolve) => {
      alertVoiceDone = resolve;
    });
    // Not the chat's words: they must not count toward what the chat has had read (D-137).
    const state = await speaking.say(say, settings.modelVoice, settings.speechRate, false);
    if (state.speaking) await finished;
  } catch {
    // The natural voice could not start: the Mac's voices read it instead.
    if (card.active()) await card.sound({ chime: false, ...mac });
  } finally {
    alertVoiceDone = null;
  }
}

/**
 * A stop word was heard while a reply was under way (D-124). The natural
 * voice is stopped here, so that does not wait on the page. The chat is told
 * first: it keeps what was left to read (D-125), and must note how far the
 * voice had got before word that it is silent arrives. Nothing of what was
 * heard goes with it.
 */
function stopReply(): void {
  forwardEvent(mainWindow, 'host.voice.interrupted', {});
  speaking?.stop();
}

/** The voice session, reaching the rest of the app only through these actions (D-113). */
function createVoiceSession(): VoiceSession {
  return new VoiceSession({
    listen: (mode, shortWords, saveAgain) => {
      if (!listening || !voiceSettings) return;
      const { phrase, language } = voiceSettings;
      void listening
        .startForSession({
          language,
          wake: mode === 'wake' ? { phrase } : null,
          interrupt: mode === 'interrupt' ? { phrase, english: language === 'en' } : null,
          shortWords,
          saveAgain,
        })
        .catch((error: unknown) => console.error('[main] Always listening could not start:', error));
    },
    mute: () => listening?.stopForSession(),
    release: () => listening?.close(),
    beep: () => shell.beep(),
    interrupt: stopReply,
    // Carries nothing: the chat reads on what it kept of the reply that was stopped (D-125).
    resume: () => forwardEvent(mainWindow, 'host.voice.resumed', {}),
    show: (state) => {
      voiceShown = state.state;
      refreshTrayMenu();
      forwardEvent(mainWindow, 'host.voice.state', state);
    },
    // The chat section is chosen; the window is neither shown nor focused.
    toChat: () => forwardEvent(mainWindow, 'host.navigate', { section: 'chat' }),
    send: (text, afterWake) => forwardEvent(mainWindow, 'host.listen.heard', { text, send: true, afterWake }),
    resolveSpoken: (id, decision) => {
      void askCore('approvals.resolveSpoken', { id, decision }).catch(() => {});
    },
    // Dictation goes to the Notes screen for the note that is open, never to the chat (D-130).
    dictationStarted: () => forwardEvent(mainWindow, 'host.dictate.started', {}),
    dictate: (text) => forwardEvent(mainWindow, 'host.dictate.heard', { text }),
    dictationEnded: (outcome) => {
      dictationByButton = false;
      forwardEvent(mainWindow, 'host.dictate.ended', { outcome });
    },
    dropHeard: () => listening?.dropSessionTail(),
  });
}

/**
 * Tells the core whether a spoken yes may answer a request that needs a click
 * (D-137). Only the main process can say so, and only from the saved setting,
 * which a native dialog switched on. If it cannot be said the core keeps it off.
 */
function tellCoreApproval(on: boolean): void {
  approveByVoice = on;
  // Switched off while a request is being read out or waits for its yes: it needs a click now.
  if (!on) voice?.clickOnly();
  void askCore('voice.approval', { on }).catch(() => {});
}

/** Approve by voice as last saved (D-137). Off until the settings have been read. */
let approveByVoice = false;

/** Starts, restarts or stops the voice session to match the saved settings. */
function followSettings(settings: HostSettings): void {
  tellCoreApproval(settings.approveByVoice);
  if (!voice) return;
  // The words are among what the listening page is started with, so a change to them starts it over.
  const wanted = settings.alwaysListen
    ? {
        phrase: settings.wakePhrase,
        language: settings.listenLanguage,
        words: settings.listenWords.join('\n'),
        // Only the natural voice is taken out of what the microphone hears (measured, D-124).
        interruptible: settings.interruptByVoice && settings.speaker === 'model',
      }
    : null;
  const changed =
    wanted === null ||
    voiceSettings === null ||
    wanted.phrase !== voiceSettings.phrase ||
    wanted.language !== voiceSettings.language ||
    wanted.words !== voiceSettings.words ||
    wanted.interruptible !== voiceSettings.interruptible;
  if (!changed) return;
  voice.disable();
  voiceSettings = wanted;
  if (wanted) {
    voice.setPaused(paused);
    voice.enable({ english: wanted.language === 'en', interruptible: wanted.interruptible });
  }
  refreshTrayMenu();
}

/** The core events the voice session follows, checked again here. */
function followForVoice(session: VoiceSession, topic: string, payload: unknown): void {
  if (topic === 'chat.event') {
    const event = events['chat.event'].safeParse(payload);
    if (event.success && event.data.type === 'turn_finished') session.turnFinished();
  } else if (topic === 'approval.requested') {
    const request = events['approval.requested'].safeParse(payload);
    // The switch as this process has it counts too: if the core could not be
    // told it went off, a request it still marks is one that needs a click.
    if (request.success) {
      session.approvalRequested({ ...request.data, spokenApproval: request.data.spokenApproval && approveByVoice });
    }
  } else if (topic === 'approval.resolved') {
    const resolved = events['approval.resolved'].safeParse(payload);
    if (resolved.success) session.approvalResolved(resolved.data.id);
  }
}

/**
 * Asks, in a native dialog the page cannot answer, before a spoken yes may
 * answer a request that needs a click (D-137). Tests read the answer from the
 * same file as for always listening; an installed build always asks.
 */
async function confirmApproveByVoice(): Promise<boolean> {
  const answerFile = app.isPackaged ? undefined : process.env['ASSISTANT_E2E_CONFIRM_FILE'];
  if (answerFile !== undefined) {
    try {
      return readFileSync(answerFile, 'utf8').trim() === 'yes';
    } catch {
      return false;
    }
  }
  const options: Electron.MessageBoxOptions = {
    type: 'warning',
    message: 'Approve requests by voice?',
    detail:
      'Today a request that needs your approval waits for a click. With this on, the assistant reads the whole request aloud and a spoken yes approves it. ' +
      'Any voice that says the wake phrase and then yes counts as yours: a recording, a call or a visitor could approve a bigger change, ' +
      'such as removing something or changing your calendar. ' +
      'A request the second check finds dangerous still needs a click.',
    buttons: ['Keep Approving by Click', 'Approve by Voice'],
    defaultId: 0,
    cancelId: 0,
  };
  const result =
    mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()
      ? await dialog.showMessageBox(mainWindow, options)
      : await dialog.showMessageBox(options);
  return result.response === 1;
}

/**
 * Asks, in a native dialog the page cannot answer, before the microphone is
 * kept open (D-112). Tests cannot click it, so a build run from source can
 * read the answer from a file instead; an installed build always asks.
 */
async function confirmAlwaysListen(): Promise<boolean> {
  const answerFile = app.isPackaged ? undefined : process.env['ASSISTANT_E2E_CONFIRM_FILE'];
  if (answerFile !== undefined) {
    try {
      return readFileSync(answerFile, 'utf8').trim() === 'yes';
    } catch {
      return false;
    }
  }
  const options: Electron.MessageBoxOptions = {
    type: 'warning',
    message: 'Listen whenever the assistant is running?',
    detail:
      'The microphone stays open while the assistant runs, even with its window closed, and macOS shows its orange dot. ' +
      'What it hears stays on this Mac, and only words after the wake phrase are used. ' +
      'Any voice that says the wake phrase counts as yours: a recording, a call or a visitor could ask for a small change and confirm it aloud. ' +
      'Anything bigger still needs a click.',
    buttons: ['Keep Listening Off', 'Listen Always'],
    defaultId: 0,
    cancelId: 0,
  };
  const result =
    mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()
      ? await dialog.showMessageBox(mainWindow, options)
      : await dialog.showMessageBox(options);
  return result.response === 1;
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
  // Dictation started by the button ends when the window is left; started by voice, it does not.
  const leftWindow = (): void => {
    if (dictationByButton) voice?.endDictation();
  };
  window.on('blur', leftWindow);
  window.on('hide', leftWindow);
  window.on('minimize', leftWindow);
  window.on('closed', () => {
    leftWindow();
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
  refreshTrayMenu();
}

/** What the menu bar says while always listening is on: waiting for the phrase, or taking words now. */
function listeningTitle(): string {
  if (voiceShown === 'off') return '';
  // A request that needs a click is not listening: the microphone is off and no word can answer it.
  if (voiceShown === 'needs-click') return 'needs a click';
  if (voiceShown === 'dictating') return 'dictating';
  return voiceShown === 'waiting' || voiceShown === 'replying' ? 'listening' : 'awake';
}

/** Rebuilds the menu bar menu so the Pause and listening items reflect the current state. */
function refreshTrayMenu(): void {
  if (!tray) return;
  tray.setTitle(paused ? 'paused' : listeningTitle());
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Assistant', click: () => showWindow() },
      ...(voiceSettings !== null
        ? [{ label: 'Stop Listening', click: () => stopListening?.() } as Electron.MenuItemConstructorOptions]
        : []),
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
