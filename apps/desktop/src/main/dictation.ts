import { appendFileSync } from 'node:fs';
import { app, Menu, type BrowserWindow } from 'electron';
import { RpcError } from '@assistant/protocol';

/**
 * Starts macOS Dictation in whatever has the keyboard in the app's window, as
 * Edit, Start Dictation would. The system does the listening and types what it
 * hears; the app never holds the microphone and never receives sound (D-100).
 * It is started only while the window is in front, so it can only ever type
 * into the app's own message box.
 */
export function createDictation(getWindow: () => BrowserWindow | null): () => void {
  // Tests cannot speak, so an unpackaged build can note each start in a file
  // instead of starting anything. Packaged builds ignore this entirely.
  const recordTo = app.isPackaged ? undefined : process.env['ASSISTANT_E2E_DICTATION_FILE'];

  return () => {
    const window = getWindow();
    if (!window || window.isDestroyed() || !window.isVisible() || !window.isFocused()) {
      throw new RpcError('refused', 'Dictation starts only while the assistant window is in front.');
    }
    if (recordTo !== undefined) {
      appendFileSync(recordTo, `${new Date().toISOString()}\n`);
      return;
    }
    Menu.sendActionToFirstResponder('startDictation:');
  };
}
