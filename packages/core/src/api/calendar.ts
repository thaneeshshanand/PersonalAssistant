import type { CalendarEvent } from '@assistant/protocol';
import type { TaskService } from '../agent/tasks';
import { ToolError } from '../errors';
import type { GoogleAccount } from '../integrations/google/account';
import type { GoogleCalendar } from '../integrations/google/calendar';
import type { Clock } from '../ports';
import { localDate } from '../scheduler/schedule';
import type { AuditLog } from '../security/audit';
import type { InboxStore } from '../security/inbox';
import type { BirthdayStore } from '../stores/birthdays';
import type { ReminderStore } from '../stores/reminders';
import type { TodoStore } from '../stores/todos';
import { MS_PER_DAY } from '../time';
import { userLog, type Area } from './handlers';
import { direct, directAsync } from './refusing';

/** How long today's events are kept before Google is asked again. */
const TODAY_EVENTS_MAX_AGE_MS = 60_000;
const TODAY_EVENTS_LISTED = 50;
/** Birthdays this many days ahead are shown on the Today screen. */
const BIRTHDAYS_AHEAD_DAYS = 7;
/** A year of birthdays is read from Google, a leap day included. */
const BIRTHDAY_IMPORT_DAYS = 366;
const BIRTHDAY_IMPORT_LISTED = 250;
const DEFAULT_AGENDA_DAYS = 14;
const AGENDA_LISTED = 200;

/** Today's events, kept briefly so that refreshing the Today screen does not ask Google every time. */
export class TodayEvents {
  #kept: { at: number; date: string; events: CalendarEvent[] } | null = null;

  /** Forgets what is kept: the calendar changed, or another account is connected. */
  clear(): void {
    this.#kept = null;
  }

  /** The events of `date`, read with `load` only when what is kept is for another day or too old. */
  async get(now: Date, date: string, load: () => Promise<CalendarEvent[]>): Promise<CalendarEvent[]> {
    const stale =
      this.#kept === null || this.#kept.date !== date || now.getTime() - this.#kept.at > TODAY_EVENTS_MAX_AGE_MS;
    if (!stale && this.#kept !== null) return this.#kept.events;
    const events = await load();
    this.#kept = { at: now.getTime(), date, events };
    return events;
  }
}

/** The Google account, the calendar screens and the Today screen. */
export function calendarHandlers(deps: {
  google: GoogleAccount;
  calendar: GoogleCalendar;
  todayEvents: TodayEvents;
  clock: Clock;
  todos: TodoStore;
  reminders: ReminderStore;
  birthdays: BirthdayStore;
  tasks: TaskService;
  inbox: InboxStore;
  audit: AuditLog;
  /** Tells clients the calendar changed. */
  calendarChanged(): void;
  onInternalError(error: unknown, context: string): void;
}): Area<'google'> & Area<'calendar'> & Area<'today'> {
  const { google, calendar, todayEvents, clock, todos, reminders, birthdays, tasks, inbox } = deps;
  const log = userLog(deps.audit);
  const startOfToday = (): Date => {
    const now = clock.now();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  };
  /** The stretch of `days` days from the start of today, as the calendar is asked for it. */
  const daysFromToday = (days: number): { from: string; to: string } => {
    const from = startOfToday();
    return { from: from.toISOString(), to: new Date(from.getTime() + days * MS_PER_DAY).toISOString() };
  };

  return {
    'today.get': async () => {
      const now = clock.now();
      const today = localDate(now);
      let events: CalendarEvent[] | null = null;
      let calendarProblem: string | null = null;
      if (google.connected()) {
        try {
          events = await todayEvents.get(now, today, async () => {
            const listing = await calendar.events({ ...daysFromToday(1), limit: TODAY_EVENTS_LISTED });
            return listing.events;
          });
        } catch (error) {
          // The rest of the Today screen does not depend on Google being reachable.
          events = [];
          calendarProblem = error instanceof ToolError ? error.message : 'The calendar could not be read.';
          if (!(error instanceof ToolError)) deps.onInternalError(error, "Reading today's events failed");
        }
      }
      return {
        date: today,
        todos: todos.list({ status: 'open', dueBefore: today }),
        reminders: reminders.today(),
        birthdays: birthdays.list(BIRTHDAYS_AHEAD_DAYS),
        briefing: tasks.latestBriefing(),
        inboxCount: inbox.count(),
        events,
        calendarProblem,
      };
    },

    'google.status': () => google.status(),
    'google.connect': async ({ clientId, clientSecret, access }) => {
      await directAsync(() => google.connect({ clientId, clientSecret, access }));
      calendar.reset();
      todayEvents.clear();
      // Which account this is, for display. Not finding out is not a failure.
      const account = await calendar.calendars(true).then(
        (list) => list.find((item) => item.primary)?.id ?? null,
        () => null,
      );
      await google.rememberAccount(account);
      log('google.connected', { access, account });
      deps.calendarChanged();
      return google.status();
    },
    'google.cancelConnect': () => {
      google.cancelConnect();
      return null;
    },
    'google.disconnect': async ({ forgetClient }) => {
      const wasConnected = google.connected();
      const withdrawn = await google.disconnect(forgetClient ?? false);
      calendar.reset();
      todayEvents.clear();
      if (wasConnected) log('google.disconnected', { withdrawn });
      deps.calendarChanged();
      return google.status();
    },
    'google.importBirthdays': async () => {
      const { events } = await directAsync(() =>
        calendar.events({
          ...daysFromToday(BIRTHDAY_IMPORT_DAYS),
          limit: BIRTHDAY_IMPORT_LISTED,
          birthdaysOnly: true,
        }),
      );
      const known = birthdays.list();
      let added = 0;
      let alreadyThere = 0;
      for (const event of events) {
        const name = birthdayName(event.title);
        const [, month, day] = event.start.split('-').map(Number);
        if (name === null || !event.allDay || month === undefined || day === undefined) continue;
        const match = (entry: { name: string; month: number; day: number }): boolean =>
          entry.month === month && entry.day === day && entry.name.toLowerCase() === name.toLowerCase();
        if (known.some(match)) {
          alreadyThere += 1;
          continue;
        }
        known.push(direct(() => birthdays.add({ name, month, day }, 'google')));
        added += 1;
      }
      log('birthdays.imported', { added, alreadyThere });
      return { added, alreadyThere };
    },
    'calendar.agenda': async ({ days }) =>
      directAsync(() => calendar.events({ ...daysFromToday(days ?? DEFAULT_AGENDA_DAYS), limit: AGENDA_LISTED })),
  };
}

/**
 * The person's name from the title Google gives a birthday ("Ada Lovelace's
 * birthday"). Returns null when nothing usable is left.
 */
function birthdayName(title: string): string | null {
  const name = title
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f<>]/g, ' ')
    .replace(/['’]s birthday$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  return name === '' || /^(happy )?birthday!?$/i.test(name) ? null : name;
}
