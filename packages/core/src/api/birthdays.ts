import type { AuditLog } from '../security/audit';
import type { BirthdayStore } from '../stores/birthdays';
import { userLog, type Area } from './handlers';
import { direct } from './refusing';

export function birthdayHandlers(deps: { birthdays: BirthdayStore; audit: AuditLog }): Area<'birthdays'> {
  const { birthdays } = deps;
  const log = userLog(deps.audit);
  return {
    'birthdays.list': () => ({ birthdays: birthdays.list() }),
    'birthdays.add': (input) => {
      const birthday = direct(() => birthdays.add(input));
      log('user.birthday', { action: 'added', name: birthday.name });
      return birthday;
    },
    'birthdays.update': ({ id, ...patch }) => {
      const birthday = direct(() => birthdays.update(id, patch));
      log('user.birthday', { action: 'changed', name: birthday.name });
      return birthday;
    },
    'birthdays.remove': ({ id }) => {
      const birthday = direct(() => birthdays.remove(id));
      log('user.birthday', { action: 'removed', name: birthday.name });
      return birthday;
    },
  };
}
