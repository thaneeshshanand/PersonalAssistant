import type { AuditLog } from '../security/audit';
import type { ReminderStore } from '../stores/reminders';
import { userLog, type Area } from './handlers';
import { direct } from './refusing';

export function reminderHandlers(deps: { reminders: ReminderStore; audit: AuditLog }): Area<'reminders'> {
  const { reminders } = deps;
  const log = userLog(deps.audit);
  return {
    'reminders.list': () => ({ reminders: reminders.list('all') }),
    'reminders.add': (input) => {
      const reminder = direct(() => reminders.add(input));
      log('user.reminder', { action: 'added', message: reminder.message });
      return reminder;
    },
    'reminders.update': ({ id, ...patch }) => {
      const reminder = direct(() => reminders.update(id, patch));
      log('user.reminder', { action: 'changed', message: reminder.message });
      return reminder;
    },
    'reminders.snooze': ({ id, minutes }) => {
      const reminder = direct(() => reminders.snooze(id, minutes));
      log('user.reminder', { action: `snoozed ${minutes} min`, message: reminder.message });
      return reminder;
    },
    'reminders.cancel': ({ id }) => {
      const reminder = direct(() => reminders.cancel(id));
      log('user.reminder', { action: 'cancelled', message: reminder.message });
      return reminder;
    },
  };
}
