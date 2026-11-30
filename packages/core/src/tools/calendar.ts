import { z } from 'zod';
import { defineTool, ToolError, type AnyTool, type ToolAssessment } from '../gateway/tool';
import type { GoogleAccount } from '../integrations/google/account';
import type { GoogleCalendar, KnownEvent } from '../integrations/google/calendar';
import { MS_PER_DAY } from '../time';
import { compact, DateOrDateTime, DateTime, field, named } from './shared';

const NOT_CONNECTED = 'Google Calendar is not connected. The user can connect it under Settings.';
const READ_ONLY =
  'The calendar is connected for reading only. The user can allow changes under Settings.';

const MAX_LISTING_DAYS = 366;
const MAX_FREE_TIME_DAYS = 31;
const MAX_EVENTS_LISTED = 100;
const MAX_SLOTS = 30;

const CalendarId = z
  .string()
  .trim()
  .min(1)
  .max(200)
  // eslint-disable-next-line no-control-regex
  .regex(/^[^\s\u0000-\u001f]+$/)
  .describe("A calendarId from calendar_list_events. Leave out for the user's own calendar.");
const EventId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{1,300}$/)
  .describe('The id of an event, from calendar_list_events.');
const ClockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
// The same narrow subset of iCalendar recurrence rules that reminders accept.
const Repeats = z
  .string()
  .trim()
  .max(200)
  .regex(/^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;[A-Z]+=[A-Z0-9,+-]+)*$/)
  .describe('iCalendar RRULE, for example FREQ=WEEKLY;BYDAY=MO.');

const isDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value);

/**
 * A time span in words, for an approval card: "Thu, 19 Nov 2026, 14:00 – 14:30".
 * The formatters are made on each call because the computer's time zone can
 * change while the app is running. A span that makes no sense is shown as given.
 */
export function when(start: string, end: string): string {
  try {
    const dayFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    const timeFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
    if (isDate(start) !== isDate(end)) return `${start} – ${end}`;
    if (isDate(start)) {
      const first = dayFormat.format(new Date(`${start}T12:00:00`));
      return start === end ? `${first}, all day` : `${first} – ${dayFormat.format(new Date(`${end}T12:00:00`))}, all day`;
    }
    const from = new Date(start);
    const to = new Date(end);
    const sameDay = dayFormat.format(from) === dayFormat.format(to);
    return sameDay
      ? `${dayFormat.format(from)}, ${timeFormat.format(from)} – ${timeFormat.format(to)}`
      : `${dayFormat.format(from)}, ${timeFormat.format(from)} – ${dayFormat.format(to)}, ${timeFormat.format(to)}`;
  } catch {
    return `${start} – ${end}`;
  }
}

/** A moment as an ISO date-time carrying this computer's UTC offset. */
export function localIso(moment: Date): string {
  const pad = (value: number): string => String(Math.trunc(Math.abs(value))).padStart(2, '0');
  const offset = -moment.getTimezoneOffset();
  return (
    `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}` +
    `T${pad(moment.getHours())}:${pad(moment.getMinutes())}:${pad(moment.getSeconds())}` +
    `${offset < 0 ? '-' : '+'}${pad(offset / 60)}:${pad(offset % 60)}`
  );
}

/**
 * Gaps of at least `minutes` between busy stretches, within the given hours of
 * each day. All-day events are ignored: they mark a day, they do not fill it.
 */
export function freeSlots(input: {
  from: Date;
  to: Date;
  minutes: number;
  dayStart: string;
  dayEnd: string;
  busy: Array<{ start: Date; end: Date }>;
}): Array<{ start: Date; end: Date }> {
  const busy = [...input.busy].sort((a, b) => a.start.getTime() - b.start.getTime());
  const [startHour, startMinute] = input.dayStart.split(':').map(Number) as [number, number];
  const [endHour, endMinute] = input.dayEnd.split(':').map(Number) as [number, number];
  const slots: Array<{ start: Date; end: Date }> = [];

  const day = new Date(input.from.getFullYear(), input.from.getMonth(), input.from.getDate());
  for (; day.getTime() <= input.to.getTime() && slots.length < MAX_SLOTS; day.setDate(day.getDate() + 1)) {
    const opens = new Date(day.getFullYear(), day.getMonth(), day.getDate(), startHour, startMinute);
    const closes = new Date(day.getFullYear(), day.getMonth(), day.getDate(), endHour, endMinute);
    let cursor = Math.max(opens.getTime(), input.from.getTime());
    const limit = Math.min(closes.getTime(), input.to.getTime());
    const offer = (until: number): void => {
      if (until - cursor >= input.minutes * 60_000 && slots.length < MAX_SLOTS) {
        slots.push({ start: new Date(cursor), end: new Date(until) });
      }
    };
    for (const stretch of busy) {
      if (stretch.end.getTime() <= cursor) continue;
      if (stretch.start.getTime() >= limit) break;
      offer(Math.min(stretch.start.getTime(), limit));
      cursor = Math.max(cursor, stretch.end.getTime());
    }
    if (cursor < limit) offer(limit);
  }
  return slots;
}

/** What the model is shown of an event. Internal markers are left out. */
function forModel(event: KnownEvent): Record<string, unknown> {
  return {
    id: event.id,
    calendarId: event.calendarId,
    calendar: event.calendarName,
    title: event.title,
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    location: event.location,
    description: event.description,
    organizer: event.organizer,
    guests: event.guests,
    repeating: event.repeating,
  };
}

function spanInDays(from: string, to: string): number {
  const span = new Date(to).getTime() - new Date(from).getTime();
  if (!(span > 0)) throw new ToolError('The end of the period must be after its start.');
  return span / MS_PER_DAY;
}

const people = (count: number): string => (count === 1 ? '1 other person' : `${count} other people`);

export interface CalendarToolDeps {
  account: GoogleAccount;
  calendar: GoogleCalendar;
  /** Called after the assistant changes an event, so open screens can refresh. */
  onChanged(): void;
}

export function createCalendarTools({ account, calendar, onChanged }: CalendarToolDeps): AnyTool[] {
  const connection = { available: () => account.connected(), unavailable: NOT_CONNECTED };

  /** Common ground for every tool that changes an existing event. */
  const target = (input: { calendarId?: string | undefined; eventId: string }): KnownEvent | ToolAssessment => {
    if (!account.canWrite()) return { forbidden: READ_ONLY };
    const event = calendar.known(input.calendarId, input.eventId);
    if (event === null) return { forbidden: 'That event was not found.' };
    if (calendar.knownCalendar(event.calendarId)?.writable !== true) {
      return { forbidden: `"${event.calendarName}" is a calendar the user can only read.` };
    }
    return event;
  };
  const isEvent = (value: KnownEvent | ToolAssessment): value is KnownEvent => 'id' in value;
  const lookUp = async (input: { calendarId?: string | undefined; eventId: string }): Promise<void> => {
    await calendar.event(input.calendarId, input.eventId);
  };
  const describeEvent = (input: { calendarId?: string | undefined; eventId: string }): KnownEvent | null =>
    calendar.known(input.calendarId, input.eventId);

  return [
    defineTool({
      name: 'calendar_list_events',
      description:
        "List events on the user's Google Calendar between two moments, soonest first. " +
        'Without a calendarId this covers every calendar the user has ticked in Google Calendar. ' +
        'Each event comes with its id and calendarId, which the other calendar tools need.',
      input: z.strictObject({
        from: DateTime,
        to: DateTime,
        calendarId: CalendarId.optional(),
        query: z.string().trim().min(1).max(100).optional().describe('Only events mentioning this text.'),
      }),
      capability: 'calendar.read',
      effect: 'read',
      baseRisk: 0,
      // Anyone can put text on a calendar by sending an invitation.
      returnsUntrusted: true,
      ...connection,
      describe: (input) => ({
        title: `Read calendar, ${when(input.from, input.to)}`,
        fields: compact([field('Calendar', calendar.knownCalendar(input.calendarId)?.name), field('Search', input.query)]),
      }),
      execute: async (input) => {
        if (spanInDays(input.from, input.to) > MAX_LISTING_DAYS) {
          throw new ToolError('Ask for at most a year of events at a time.');
        }
        const { events, truncated } = await calendar.events({ ...input, limit: MAX_EVENTS_LISTED });
        return {
          events: events.map(forModel),
          ...(truncated ? { note: 'There are more events than shown. Narrow the dates to see the rest.' } : {}),
        };
      },
    }),

    defineTool({
      name: 'calendar_free_time',
      description:
        "Find gaps in the user's calendar of at least a given length, within working hours " +
        '(09:00 to 18:00 unless told otherwise). Returns start and end times only.',
      input: z.strictObject({
        from: DateTime,
        to: DateTime,
        minutes: z.number().int().min(5).max(720).describe('How long the gap must be.'),
        dayStart: ClockTime.optional().describe('Earliest time of day to consider, HH:MM. Defaults to 09:00.'),
        dayEnd: ClockTime.optional().describe('Latest time of day to consider, HH:MM. Defaults to 18:00.'),
      }),
      capability: 'calendar.read',
      effect: 'read',
      baseRisk: 0,
      // Only times computed here come back, never anything written on an event.
      returnsUntrusted: false,
      ...connection,
      describe: (input) => ({
        title: `Look for free time, ${when(input.from, input.to)}`,
        fields: [{ label: 'At least', value: `${input.minutes} minutes` }],
      }),
      execute: async (input) => {
        if (spanInDays(input.from, input.to) > MAX_FREE_TIME_DAYS) {
          throw new ToolError('Look for free time across at most a month at once.');
        }
        const dayStart = input.dayStart ?? '09:00';
        const dayEnd = input.dayEnd ?? '18:00';
        if (dayEnd <= dayStart) throw new ToolError('The latest time of day must be after the earliest.');
        const { events, truncated } = await calendar.events({ from: input.from, to: input.to, limit: 250 });
        const slots = freeSlots({
          from: new Date(input.from),
          to: new Date(input.to),
          minutes: input.minutes,
          dayStart,
          dayEnd,
          busy: events
            .filter((event) => !event.allDay)
            .map((event) => ({ start: new Date(event.start), end: new Date(event.end) })),
        });
        return {
          free: slots.map((slot) => ({ start: localIso(slot.start), end: localIso(slot.end) })),
          ...(truncated ? { note: 'The calendar has too many events in this period to be sure. Narrow the dates.' } : {}),
        };
      },
    }),

    defineTool({
      name: 'calendar_create_event',
      description:
        "Add an event to the user's Google Calendar. For an all-day event give start and end as dates, " +
        'with end being the last day it covers. Nobody else is invited or notified.',
      input: z.strictObject({
        title: z.string().trim().min(1).max(300),
        start: DateOrDateTime,
        end: DateOrDateTime,
        location: z.string().trim().min(1).max(300).optional(),
        description: z.string().trim().min(1).max(2000).optional(),
        repeats: Repeats.optional(),
        calendarId: CalendarId.optional(),
      }),
      capability: 'calendar.write',
      effect: 'write',
      baseRisk: 2,
      returnsUntrusted: false,
      ...connection,
      prepare: async () => {
        await calendar.calendars();
      },
      assess: (input) => {
        if (!account.canWrite()) return { forbidden: READ_ONLY };
        const where = calendar.knownCalendar(input.calendarId);
        if (where === null) return { forbidden: 'That calendar was not found.' };
        if (!where.writable) return { forbidden: `"${where.name}" is a calendar the user can only read.` };
        return {
          reasons: ['Adds an event to your calendar.'],
          alwaysAllow: { scopeKey: `calendar-create:${where.id}`, label: `Add events to "${where.name}"` },
        };
      },
      describe: (input) => ({
        title: `Add event "${input.title}"`,
        fields: compact([
          field('When', when(input.start, input.end)),
          field('Repeats', input.repeats),
          field('Where', input.location),
          field('Notes', input.description),
          field('Calendar', calendar.knownCalendar(input.calendarId)?.name),
        ]),
      }),
      execute: async (input) => {
        const { calendarId, ...draft } = input;
        const created = await calendar.create(calendarId, draft);
        onChanged();
        return { created: { id: created.id, calendarId: created.calendarId, start: created.start, end: created.end } };
      },
    }),

    defineTool({
      name: 'calendar_update_event',
      description:
        'Change the title, time, place or notes of an existing calendar event. Give only what changes. ' +
        'For a repeating event, the id from calendar_list_events changes that one occurrence. Nobody is emailed.',
      input: z
        .strictObject({
          eventId: EventId,
          calendarId: CalendarId.optional(),
          title: z.string().trim().min(1).max(300).optional(),
          start: DateOrDateTime.optional(),
          end: DateOrDateTime.optional(),
          location: z.string().trim().max(300).optional(),
          description: z.string().trim().max(2000).optional(),
        })
        .refine(
          (input) =>
            input.title !== undefined ||
            input.start !== undefined ||
            input.end !== undefined ||
            input.location !== undefined ||
            input.description !== undefined,
          'Say what to change.',
        ),
      capability: 'calendar.write',
      effect: 'write',
      baseRisk: 2,
      returnsUntrusted: false,
      ...connection,
      prepare: lookUp,
      assess: (input) => {
        const event = target(input);
        if (!isEvent(event)) return event;
        if (!event.organizedByMe) {
          return { risk: 3, effect: 'outward', reasons: ['This event was created by someone else.'] };
        }
        if (event.guests.length > 0) {
          return {
            risk: 3,
            effect: 'outward',
            reasons: [`${people(event.guests.length)} on this event will see the change.`],
          };
        }
        if (event.wholeSeries) return { risk: 3, reasons: ['Changes every occurrence of a repeating event.'] };
        return {
          reasons: [event.repeating ? 'Changes one occurrence of a repeating event.' : 'Changes an existing event.'],
          alwaysAllow: {
            scopeKey: `calendar-edit:${event.calendarId}`,
            label: `Edit events with nobody else on them in "${event.calendarName}"`,
          },
        };
      },
      describe: (input) => {
        const event = describeEvent(input);
        if (event === null) return { title: 'Edit a calendar event', fields: [] };
        const moved = input.start !== undefined || input.end !== undefined;
        const change = (before: string | null, after: string | undefined): string | undefined =>
          after === undefined ? undefined : `${before ?? '(none)'} → ${after === '' ? '(none)' : after}`;
        return {
          title: `Edit event ${named(event.title)}`,
          fields: compact([
            field('Title', change(event.title, input.title)),
            field(
              'When',
              moved
                ? `${when(event.start, event.end)} → ${when(input.start ?? event.start, input.end ?? event.end)}`
                : when(event.start, event.end),
            ),
            field('Where', change(event.location, input.location)),
            field('Notes', input.description === undefined ? undefined : input.description || '(cleared)'),
            field('Other people', event.guests.join(', ')),
            field('Calendar', event.calendarName),
          ]),
        };
      },
      execute: async (input) => {
        const { calendarId, eventId, ...changes } = input;
        const updated = await calendar.update(calendarId, eventId, changes);
        onChanged();
        return { updated: { id: updated.id, calendarId: updated.calendarId, start: updated.start, end: updated.end } };
      },
    }),

    defineTool({
      name: 'calendar_delete_event',
      description:
        'Delete an event from the calendar. For a repeating event, the id from calendar_list_events deletes that one occurrence.',
      input: z.strictObject({ eventId: EventId, calendarId: CalendarId.optional() }),
      capability: 'calendar.delete',
      effect: 'destructive',
      baseRisk: 3,
      returnsUntrusted: false,
      ...connection,
      prepare: lookUp,
      assess: (input) => {
        const event = target(input);
        if (!isEvent(event)) return event;
        return {
          reasons: compact([
            event.guests.length > 0 ? `${people(event.guests.length)} will lose it from their calendars too.` : null,
            event.organizedByMe ? null : 'This event was created by someone else.',
            event.wholeSeries ? 'Deletes every occurrence of a repeating event.' : null,
          ]),
        };
      },
      describe: (input) => {
        const event = describeEvent(input);
        if (event === null) return { title: 'Delete a calendar event', fields: [] };
        return {
          title: `Delete event ${named(event.title)}`,
          fields: compact([
            field('When', when(event.start, event.end)),
            field('Other people', event.guests.join(', ')),
            field('Calendar', event.calendarName),
          ]),
        };
      },
      execute: async (input) => {
        await calendar.remove(input.calendarId, input.eventId);
        onChanged();
        return { deleted: true };
      },
    }),

    defineTool({
      name: 'calendar_invite_guests',
      description:
        'Invite people to an existing calendar event by email address. Google sends each of them an invitation email.',
      input: z.strictObject({
        eventId: EventId,
        calendarId: CalendarId.optional(),
        emails: z.array(z.email().max(200)).min(1).max(20),
      }),
      capability: 'calendar.invite',
      effect: 'outward',
      baseRisk: 3,
      returnsUntrusted: false,
      ...connection,
      prepare: lookUp,
      assess: (input) => {
        const event = target(input);
        if (!isEvent(event)) return event;
        return { reasons: ['Google emails an invitation to each person added.'] };
      },
      describe: (input) => {
        const event = describeEvent(input);
        const count = input.emails.length;
        return {
          title: `Invite ${count === 1 ? '1 person' : `${count} people`} to ${event === null ? 'an event' : named(event.title)}`,
          fields: compact([
            field('Invite', input.emails.join(', ')),
            field('When', event === null ? undefined : when(event.start, event.end)),
            field('Already on it', event?.guests.join(', ')),
            field('Calendar', event?.calendarName),
          ]),
        };
      },
      execute: async (input) => {
        await calendar.invite(input.calendarId, input.eventId, input.emails);
        onChanged();
        return { invited: input.emails };
      },
    }),
  ];
}
