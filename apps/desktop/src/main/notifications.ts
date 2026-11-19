import { appendFileSync } from 'node:fs';
import { app, Notification } from 'electron';
import type { Notice } from '@assistant/core';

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
 */
export function showNotice(notice: Notice, actions: NoticeActions): void {
  // Tests cannot read real notifications, so an unpackaged build can record
  // them in a file instead of showing them. Packaged builds ignore this.
  const recordTo = app.isPackaged ? undefined : process.env['ASSISTANT_E2E_NOTICES_FILE'];
  if (recordTo !== undefined) {
    appendFileSync(recordTo, `${JSON.stringify(notice)}\n`);
    return;
  }
  if (!Notification.isSupported()) return;

  const about = notice.about;
  const notification = new Notification({
    title: notice.title,
    body: notice.body,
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
  live.add(notification);
  notification.show();
}
