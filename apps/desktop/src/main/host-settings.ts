import { uptime } from 'node:os';
import { app, nativeTheme } from 'electron';
import { createDispatcher, hostApi, RpcError, type HostSettings, type RpcHandler } from '@assistant/protocol';
import type { Listening } from './listening';
import type { Speaking } from './speaking';
import { loadAppearance, saveAppearance } from './appearance';
import { loadPreferences, savePreferences } from './preferences';

/**
 * Puts the window in the look saved in Settings. Called once at startup, before
 * the window opens, so that it never flashes the other look first.
 */
export function applySavedAppearance(preferencesFile: string): void {
  nativeTheme.themeSource = loadAppearance(preferencesFile);
}

/** The wake phrase until it is renamed in Settings (D-111). */
export const DEFAULT_WAKE_PHRASE = 'Hey Assistant';

export function readSettings(preferencesFile: string): HostSettings {
  const saved = loadPreferences(preferencesFile);
  // Never on without Listen in the app, whatever the file says.
  const alwaysListen = (saved.alwaysListen ?? false) && (saved.listenInApp ?? false);
  return {
    packaged: app.isPackaged,
    // Asking macOS about a login item only makes sense for an installed app.
    startAtLogin: app.isPackaged && app.getLoginItemSettings().openAtLogin,
    appearance: nativeTheme.themeSource,
    speakReplies: saved.speakReplies ?? false,
    speaker: saved.speaker ?? 'mac',
    modelVoice: saved.modelVoice ?? 'af_heart',
    voice: saved.voice ?? null,
    speechRate: saved.speechRate ?? 1,
    readReminders: saved.readReminders ?? true,
    listenInApp: saved.listenInApp ?? false,
    listenLanguage: saved.listenLanguage ?? 'en',
    alwaysListen,
    wakePhrase: saved.wakePhrase ?? DEFAULT_WAKE_PHRASE,
    listenWords: saved.listenWords ?? [],
    interruptByVoice: saved.interruptByVoice ?? true,
    // Never on without always listening: only a request that was spoken can be answered aloud.
    approveByVoice: (saved.approveByVoice ?? false) && alwaysListen,
  };
}


/**
 * Settings that belong to the application rather than the core. Like the
 * core's own settings they can be reached from the window but not by the agent.
 */
export function createHostHandler(options: {
  preferencesFile: string;
  listening: Listening;
  speaking: Speaking;
  /**
   * The native dialog that must say yes before always listening is switched
   * on (D-112). Shown by the main process, so a page cannot answer it.
   */
  confirmAlwaysListen: () => Promise<boolean>;
  /**
   * The native dialog that must say yes before a spoken yes may answer a
   * request that needs a click (D-137). Likewise the main process's alone.
   */
  confirmApproveByVoice: () => Promise<boolean>;
  /** Told of every change to the speech settings, so the voice session can follow. */
  onSpeechChanged: (settings: HostSettings) => void;
  /** The chat window says when it starts and stops reading aloud. */
  onPageSpeaking: (speaking: boolean) => void;
  /** The chat says it has read a request out to its end (D-137). */
  onReadOut: (id: string) => void;
  /**
   * Dictation into the open note while always listening is on (D-130): the
   * voice session takes it. `start` returns whether it began.
   */
  dictation: { start: () => boolean; stop: () => void; started: () => void; failed: () => void; inFront: () => boolean };
}): RpcHandler {
  const read = (): HostSettings => readSettings(options.preferencesFile);
  return createDispatcher(hostApi, {
    'host.settings.get': () => read(),
    'host.settings.setStartAtLogin': ({ enabled }) => {
      if (!app.isPackaged) {
        throw new RpcError('refused', 'Start at login is available once the app is installed.');
      }
      app.setLoginItemSettings({ openAtLogin: enabled });
      return read();
    },
    'host.settings.setAppearance': ({ appearance }) => {
      // Saved first: if that fails the window keeps its look and the page is told why.
      try {
        saveAppearance(options.preferencesFile, appearance);
      } catch {
        throw new RpcError('internal', 'The appearance could not be saved.');
      }
      // The page follows by itself: this is what its light and dark styles answer to.
      nativeTheme.themeSource = appearance;
      return read();
    },
    'host.settings.setSpeech': async (requested) => {
      const before = read();
      const change = { ...requested };
      // Listening off takes always listening with it.
      if (change.listenInApp === false) change.alwaysListen = false;
      if (change.alwaysListen === true && !before.alwaysListen) {
        if (!(change.listenInApp ?? before.listenInApp)) {
          throw new RpcError('refused', 'Switch on Listen in the app first.');
        }
        // Only a yes in the native dialog switches it on; a no leaves it off.
        if (!(await options.confirmAlwaysListen())) delete change.alwaysListen;
      } else if (
        change.wakePhrase !== undefined &&
        change.wakePhrase !== before.wakePhrase &&
        before.alwaysListen &&
        change.alwaysListen !== false
      ) {
        // The phrase decides what heard in the background may leave the
        // listening page, so while it is listening a new one asks too (D-112).
        if (!(await options.confirmAlwaysListen())) delete change.wakePhrase;
      }
      // Approve by voice (D-137) goes with always listening.
      const always = (change.listenInApp ?? before.listenInApp) && (change.alwaysListen ?? before.alwaysListen);
      if (change.approveByVoice === true && !before.approveByVoice) {
        if (!always) throw new RpcError('refused', 'Switch on Always listen first.');
        // Only a yes in the native dialog switches it on; a no leaves it off.
        if (!(await options.confirmApproveByVoice())) delete change.approveByVoice;
      }
      // Off whenever always listening is off or has only now been switched
      // on, so it never comes back without its own dialog. Written only where
      // it had been saved on: a setting never chosen is not put in the file.
      if (!always || (!before.alwaysListen && change.approveByVoice !== true)) {
        if (loadPreferences(options.preferencesFile).approveByVoice === true) change.approveByVoice = false;
        else delete change.approveByVoice;
      }
      // Only what was sent is written: the shape refuses anything else.
      try {
        savePreferences(options.preferencesFile, change);
      } catch {
        throw new RpcError('internal', 'The speech settings could not be saved.');
      }
      const now = read();
      // Switched off: the listening window and the model it holds go at once.
      if (!now.listenInApp) options.listening.close();
      // Likewise the speaking window, once the Mac voices are chosen.
      if (now.speaker !== 'model') options.speaking.close();
      options.onSpeechChanged(now);
      return now;
    },
    'host.voice.speaking': ({ speaking }) => {
      options.onPageSpeaking(speaking);
      return null;
    },
    'host.voice.readOut': ({ id }) => {
      options.onReadOut(id);
      return null;
    },
    'host.listen.start': () => {
      const { listenInApp, listenLanguage } = read();
      if (!listenInApp) throw new RpcError('refused', 'Listen in the app is switched off in Settings, Voice.');
      return options.listening.start(listenLanguage);
    },
    'host.listen.stop': () => options.listening.stop(),
    'host.dictate.start': async () => {
      const { listenInApp, alwaysListen, listenLanguage } = read();
      if (!listenInApp) throw new RpcError('refused', 'Listen in the app is switched off in Settings, Voice.');
      if (alwaysListen) {
        // The button is pressed in the window. Without this a page could have every
        // stretch heard in the background handed to it, with no wake phrase (D-130).
        if (!options.dictation.inFront()) {
          throw new RpcError('refused', 'Dictation starts by its button only while the assistant window is in front.');
        }
        // The session owns the microphone; it says itself that dictation began.
        if (!options.dictation.start()) throw new RpcError('refused', 'Dictation cannot start just now. Try again in a moment.');
        return null;
      }
      // Said first: what is heard can arrive as soon as listening starts.
      options.dictation.started();
      try {
        const state = await options.listening.start(listenLanguage, 'dictate');
        // Overtaken by a stop while it waited: the note's screen is told it did not begin.
        if (state.state === 'off') options.dictation.failed();
      } catch (error) {
        options.dictation.failed();
        throw error;
      }
      return null;
    },
    'host.dictate.stop': () => {
      options.dictation.stop();
      options.listening.stopDictation();
      return null;
    },
    'host.speak.say': ({ sentences, rate }) => {
      const { speaker, modelVoice } = read();
      if (speaker !== 'model') throw new RpcError('refused', 'The natural voice is not chosen in Settings, Voice.');
      // The voice saved in Settings; choosing one saves it at once, so "Try it" needs no other.
      return options.speaking.say(sentences, modelVoice, rate);
    },
    'host.speak.stop': () => options.speaking.stop(),
  });
}

/** How soon after the Mac starts a launch is taken to be the automatic one. */
const LOGIN_LAUNCH_WINDOW_SECONDS = 180;

/**
 * True when macOS started the app as a login item, in which case it stays in
 * the menu bar. Current versions of macOS no longer say so directly, so a
 * launch shortly after the Mac starts, with start at login switched on, is
 * taken to be that one. (Opening the app by hand in that time reaches the copy
 * already running, which shows its window.) After logging out and back in
 * without a restart the window does open.
 */
export function openedAtLogin(): boolean {
  if (!app.isPackaged) return false;
  const settings = app.getLoginItemSettings();
  if (!settings.openAtLogin) return false;
  return settings.wasOpenedAtLogin === true || uptime() < LOGIN_LAUNCH_WINDOW_SECONDS;
}
