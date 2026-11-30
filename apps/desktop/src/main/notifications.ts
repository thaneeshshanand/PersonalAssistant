import { appendFileSync } from 'node:fs';
import { app, Notification } from 'electron';
import type { Notice } from '@assistant/core';
import { devSwitch } from './dev-switches';

const SNOOZE_MINUTES = 10;

export interface NoticeActions {
  /** Brings the window forward on the screen the notice is about. */
  open(section: 'today' | 'automations'): void;
  snoozeReminder(id: string, minutes: number): void;
}

// A notification that is garbage-collected stops reporting clicks, so shown ones are kept here.
const live = new Set<Notification>();

/**
 * Shows a macOS notification. Clicking it opens the relevant screen; a
 * reminder also offers a snooze button (buttons need a signed build to appear).
 * macOS may hide or refuse it, which is why a reminder also gets the app's own
 * card (D-121).
 */
export function showNotice(notice: Notice, actions: NoticeActions): void {
  // Tests cannot read real notifications, so an unpackaged build can record
  // them in a file instead of showing them. Packaged builds ignore this.
  const recordTo = devSwitch(app, 'ASSISTANT_E2E_NOTICES_FILE');
  if (recordTo !== undefined) {
    appendFileSync(recordTo, `${JSON.stringify(notice)}\n`);
    return;
  }
  if (!Notification.isSupported()) {
    console.error('[main] macOS notifications are not available to this app.');
    return;
  }

  const about = notice.about;
  const notification = new Notification({
    title: notice.title,
    body: notice.body,
    // A reminder or a birthday also shows the app's own card, which makes the sound (D-121).
    silent: about.kind === 'reminder' || about.kind === 'birthday',
    ...(about.kind === 'reminder'
      ? { actions: [{ type: 'button' as const, text: `Snooze ${SNOOZE_MINUTES} min` }], closeButtonText: 'Done' }
      : {}),
  });
  const forget = (): void => void live.delete(notification);

  notification.on('click', () => {
    actions.open(about.kind === 'inbox' || about.kind === 'task' ? 'automations' : 'today');
    forget();
  });
  notification.on('action', () => {
    if (about.kind === 'reminder') actions.snoozeReminder(about.id, SNOOZE_MINUTES);
    forget();
  });
  notification.on('close', forget);
  // macOS can refuse without saying why; at least it is no longer refused in silence.
  notification.on('failed', (_event, error) => {
    console.error(`[main] macOS refused a notification: ${error}`);
    forget();
  });
  live.add(notification);
  notification.show();
}
