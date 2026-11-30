import { readFileSync, writeFileSync } from 'node:fs';
import { app, dialog, shell, type BrowserWindow } from 'electron';
import { devSwitch } from './dev-switches';

/**
 * The questions only the person at the Mac can answer, and the one address
 * handed to their browser. Each is asked by macOS itself, where neither the
 * page nor the model can give the answer.
 *
 * Tests cannot click a native dialog or drive the real browser, so a run from
 * source can read each answer from a file the test controls. An installed
 * build has no such file (dev-switches.ts) and always asks.
 */

export interface DialogDeps {
  /** The chat window, if it is open. */
  window(): BrowserWindow | null;
  /** Brings the chat window to the front, opening it if need be. */
  showWindow(): void;
}

export interface Dialogs {
  /** Before a spoken yes may answer a request that needs a click (D-137). */
  confirmApproveByVoice(): Promise<boolean>;
  /** Before the microphone is kept open (D-112). */
  confirmAlwaysListen(): Promise<boolean>;
  /**
   * The system folder chooser. This is the only way a folder path ever reaches
   * the core: neither the page nor the model can supply one.
   */
  pickFolder(request: { title: string; startIn: string | null }): Promise<string | null>;
}

export function createDialogs(deps: DialogDeps): Dialogs {
  /** A warning with two buttons, the safe one first and chosen by Return or Escape. True only for the other. */
  async function confirm(question: { message: string; detail: string; no: string; yes: string }): Promise<boolean> {
    const answerFile = devSwitch(app, 'ASSISTANT_E2E_CONFIRM_FILE');
    if (answerFile !== undefined) {
      try {
        return readFileSync(answerFile, 'utf8').trim() === 'yes';
      } catch {
        return false;
      }
    }
    const options: Electron.MessageBoxOptions = {
      type: 'warning',
      message: question.message,
      detail: question.detail,
      buttons: [question.no, question.yes],
      defaultId: 0,
      cancelId: 0,
    };
    const window = deps.window();
    const result =
      window && !window.isDestroyed() && window.isVisible()
        ? await dialog.showMessageBox(window, options)
        : await dialog.showMessageBox(options);
    return result.response === 1;
  }

  return {
    confirmApproveByVoice: () =>
      confirm({
        message: 'Approve requests by voice?',
        detail:
          'Today a request that needs your approval waits for a click. With this on, the assistant reads the whole request aloud and a spoken yes approves it. ' +
          'Any voice that says the wake phrase and then yes counts as yours: a recording, a call or a visitor could approve a bigger change, ' +
          'such as removing something or changing your calendar. ' +
          'A request the second check finds dangerous still needs a click.',
        no: 'Keep Approving by Click',
        yes: 'Approve by Voice',
      }),

    confirmAlwaysListen: () =>
      confirm({
        message: 'Listen whenever the assistant is running?',
        detail:
          'The microphone stays open while the assistant runs, even with its window closed, and macOS shows its orange dot. ' +
          'What it hears stays on this Mac, and only words after the wake phrase are used. ' +
          'Any voice that says the wake phrase counts as yours: a recording, a call or a visitor could ask for a small change and confirm it aloud. ' +
          'Anything bigger still needs a click.',
        no: 'Keep Listening Off',
        yes: 'Listen Always',
      }),

    async pickFolder(request) {
      const answerFile = devSwitch(app, 'ASSISTANT_E2E_PICK_FILE');
      if (answerFile !== undefined) {
        const answer = readFileSync(answerFile, 'utf8').trim();
        return answer === '' ? null : answer;
      }

      deps.showWindow();
      const options: Electron.OpenDialogOptions = {
        title: request.title,
        message: request.title,
        buttonLabel: 'Share Folder',
        properties: ['openDirectory', 'createDirectory'],
        ...(request.startIn === null ? {} : { defaultPath: request.startIn }),
      };
      const window = deps.window();
      const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
  };
}

/**
 * Opens Google's sign-in page in the user's own browser. This is the only
 * address the app ever hands to the browser; anything else is refused here,
 * whatever asked for it.
 */
export async function openSignInPage(url: string): Promise<void> {
  // A run from source can note the address in a file instead of opening it.
  const recordTo = devSwitch(app, 'ASSISTANT_E2E_BROWSER_FILE');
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
