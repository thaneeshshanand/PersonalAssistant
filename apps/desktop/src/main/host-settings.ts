import { uptime } from 'node:os';
import { app } from 'electron';
import { createDispatcher, hostApi, RpcError, type HostSettings, type RpcHandler } from '@assistant/protocol';

function read(): HostSettings {
  return {
    packaged: app.isPackaged,
    // Asking macOS about a login item only makes sense for an installed app.
    startAtLogin: app.isPackaged && app.getLoginItemSettings().openAtLogin,
  };
}

/**
 * Settings that belong to the application rather than the core. Like the
 * core's own settings they can be reached from the window but not by the agent.
 */
export function createHostHandler(): RpcHandler {
  return createDispatcher(hostApi, {
    'host.settings.get': () => read(),
    'host.settings.setStartAtLogin': ({ enabled }) => {
      if (!app.isPackaged) {
        throw new RpcError('refused', 'Start at login is available once the app is installed.');
      }
      app.setLoginItemSettings({ openAtLogin: enabled });
      return read();
    },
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
