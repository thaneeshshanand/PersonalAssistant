import { app, Menu, nativeImage, Tray } from 'electron';
import type { VoiceState } from '@assistant/protocol';
import { TRAY_ICON_1X, TRAY_ICON_2X } from './tray-icon';

/**
 * The assistant's item in the menu bar: its icon, a word beside it while it is
 * paused or listening, and a short menu. It holds no state of its own; it is
 * told to look again whenever what it shows may have changed.
 */

export interface MenuBarState {
  paused: boolean;
  /** Whether always listening is on, which adds Stop Listening to the menu. */
  alwaysListening: boolean;
  voice: VoiceState['state'];
}

export interface MenuBarDeps {
  state(): MenuBarState;
  open(): void;
  stopListening(): void;
  /** The kill switch: stops running work and blocks every tool until unchecked. */
  setPaused(paused: boolean): void;
}

export interface MenuBar {
  /** Rebuilds the title and menu so the Pause and listening items show the current state. */
  refresh(): void;
}

export function createMenuBar(deps: MenuBarDeps): MenuBar {
  // A template image: macOS draws it in whatever colour suits the menu bar.
  const icon = nativeImage.createFromBuffer(Buffer.from(TRAY_ICON_1X, 'base64'), { scaleFactor: 1 });
  icon.addRepresentation({ scaleFactor: 2, buffer: Buffer.from(TRAY_ICON_2X, 'base64') });
  icon.setTemplateImage(true);
  const tray = new Tray(icon);
  tray.setToolTip('Assistant');

  const menuBar: MenuBar = {
    refresh() {
      const state = deps.state();
      tray.setTitle(state.paused ? 'paused' : listeningTitle(state.voice));
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: 'Open Assistant', click: () => deps.open() },
          ...(state.alwaysListening
            ? [{ label: 'Stop Listening', click: () => deps.stopListening() } as Electron.MenuItemConstructorOptions]
            : []),
          {
            label: 'Pause Assistant',
            type: 'checkbox',
            checked: state.paused,
            click: (item) => deps.setPaused(item.checked),
          },
          { type: 'separator' },
          { label: 'Quit', click: () => app.quit() },
        ]),
      );
    },
  };
  menuBar.refresh();
  return menuBar;
}

/** What the menu bar says while always listening is on: waiting for the phrase, or taking words now. */
function listeningTitle(voice: VoiceState['state']): string {
  if (voice === 'off') return '';
  // A request that needs a click is not listening: the microphone is off and no word can answer it.
  if (voice === 'needs-click') return 'needs a click';
  if (voice === 'dictating') return 'dictating';
  return voice === 'waiting' || voice === 'replying' ? 'listening' : 'awake';
}
