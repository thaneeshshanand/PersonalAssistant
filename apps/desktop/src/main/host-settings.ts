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

/** True when macOS started the app as a login item, in which case it stays in the menu bar. */
export function openedAtLogin(): boolean {
  return app.isPackaged && app.getLoginItemSettings().wasOpenedAtLogin === true;
}
