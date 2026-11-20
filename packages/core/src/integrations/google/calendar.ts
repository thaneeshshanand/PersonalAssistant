import type { CalendarEvent } from '@assistant/protocol';
import { ToolError } from '../../gateway/tool';
import type { GoogleAccount } from './account';
import type { GoogleEndpoints } from './endpoints';
import type { Fetch } from './oauth';

/**
 * A small client for the parts of the Google Calendar API the assistant uses.
 * Every request carries a token from the connected account and goes to the
 * Calendar address only; a redirect anywhere else is treated as an error, so
 * the token cannot be carried to another host.
 */

const REQUEST_TIMEOUT_MS = 15_000;
const CALENDAR_LIST_MAX_AGE_MS = 5 * 60_000;
/** How many of the user's calendars one listing reads. */
const MAX_CALENDARS_PER_LISTING = 10;
const MAX_REMEMBERED_EVENTS = 500;
const MAX_GUESTS_SHOWN = 50;

const TITLE_LIMIT = 300;
const LOCATION_LIMIT = 300;
const DESCRIPTION_LIMIT = 2000;

export interface CalendarInfo {
  id: string;
  name: string;
  primary: boolean;
  /** The user may add and change events on it. */
  writable: boolean;
  /** Ticked in the user's own Google Calendar. */
  shown: boolean;
}

/** An event as last seen, with what is needed to change it safely. */
export interface KnownEvent extends CalendarEvent {
  /** Google's version marker. A change is refused if the event has moved on since. */
  etag: string | null;
  /** The whole repeating series, as opposed to one occurrence of it. */
  wholeSeries: boolean;
}

export interface EventDraft {
  title: string;
  start: string;
  end: string;
  location?: string | undefined;
  description?: string | undefined;
  /** An RRULE line without its "RRULE:" prefix. */
  repeats?: string | undefined;
}

export type EventChanges = Partial<Pick<EventDraft, 'title' | 'start' | 'end' | 'location' | 'description'>>;

interface RawTime {
  date?: string;
  dateTime?: string;
}
interface RawEvent {
  id?: string;
  etag?: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: RawTime;
  end?: RawTime;
  organizer?: { email?: string; displayName?: string; self?: boolean };
  attendees?: Array<{ email?: string; self?: boolean; resource?: boolean }>;
  recurrence?: string[];
  recurringEventId?: string;
  birthdayProperties?: { type?: string };
}

const isDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value);

/** Moves a calendar date by whole days. */
export function addDays(date: string, days: number): string {
  const moved = new Date(`${date}T00:00:00Z`);
  moved.setUTCDate(moved.getUTCDate() + days);
  return moved.toISOString().slice(0, 10);
}

const clip = (text: string | undefined, limit: number): string | null => {
  const tidy = (text ?? '').trim();
  if (tidy === '') return null;
  return tidy.length <= limit ? tidy : `${tidy.slice(0, limit)}…`;
};

function timeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Start and end in Google's form. An all-day event ends, for Google, on the day after its last day. */
function toRawTimes(start: string, end: string): { start: Record<string, string>; end: Record<string, string> } {
  if (isDate(start) !== isDate(end)) {
    throw new ToolError('Give the start and end both as dates (for an all-day event) or both as date-times.');
  }
  if (isDate(start)) {
    if (end < start) throw new ToolError('The event would end before it starts.');
    return { start: { date: start }, end: { date: addDays(end, 1) } };
  }
  if (new Date(end).getTime() <= new Date(start).getTime()) {
    throw new ToolError('The event would end before it starts.');
  }
  return { start: { dateTime: start, timeZone: timeZone() }, end: { dateTime: end, timeZone: timeZone() } };
}

export class GoogleCalendar {
  readonly #account: GoogleAccount;
  readonly #endpoints: GoogleEndpoints;
  readonly #fetch: Fetch;
  readonly #now: () => number;
  #calendars: { at: number; list: CalendarInfo[] } | null = null;
  readonly #events = new Map<string, KnownEvent>();

  constructor(deps: { account: GoogleAccount; endpoints: GoogleEndpoints; fetch: Fetch; now(): number }) {
    this.#account = deps.account;
    this.#endpoints = deps.endpoints;
    this.#fetch = deps.fetch;
    this.#now = deps.now;
  }

  /** Forgets everything read so far. Called when the account changes. */
  reset(): void {
    this.#calendars = null;
    this.#events.clear();
  }

  async calendars(fresh = false): Promise<CalendarInfo[]> {
    if (!fresh && this.#calendars !== null && this.#now() - this.#calendars.at < CALENDAR_LIST_MAX_AGE_MS) {
      return this.#calendars.list;
    }
    const data = await this.#request<{
      items?: Array<{
        id?: string;
        summary?: string;
        summaryOverride?: string;
        primary?: boolean;
        accessRole?: string;
        selected?: boolean;
        hidden?: boolean;
        deleted?: boolean;
      }>;
    }>('GET', '/users/me/calendarList', { query: { maxResults: '250' } });
    const list = (data.items ?? [])
      .filter((item) => typeof item.id === 'string' && item.deleted !== true)
      .map((item) => ({
        id: item.id!,
        name: clip(item.summaryOverride ?? item.summary, 100) ?? item.id!,
        primary: item.primary === true,
        writable: item.accessRole === 'owner' || item.accessRole === 'writer',
        shown: item.selected === true && item.hidden !== true,
      }))
      // The user's own calendar first, then by name.
      .sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name));
    this.#calendars = { at: this.#now(), list };
    return list;
  }

  /** The calendars last read, without asking Google. Empty until they have been read once. */
  knownCalendars(): CalendarInfo[] {
    return this.#calendars?.list ?? [];
  }

  /** The calendar meant by an id, by "primary", or by nothing at all (the user's own). */
  knownCalendar(id: string | undefined): CalendarInfo | null {
    const list = this.knownCalendars();
    return (id === undefined || id === 'primary' ? list.find((item) => item.primary) : list.find((item) => item.id === id)) ?? null;
  }

  /** The event as last seen, without asking Google. */
  known(calendarId: string | undefined, eventId: string): KnownEvent | null {
    const calendar = this.knownCalendar(calendarId);
    return calendar === null ? null : (this.#events.get(key(calendar.id, eventId)) ?? null);
  }

  /**
   * Events between two moments, soonest first, from one calendar or from every
   * calendar the user has ticked in Google Calendar.
   */
  async events(range: {
    from: string;
    to: string;
    calendarId?: string | undefined;
    query?: string | undefined;
    limit: number;
    /** Only the birthdays Google keeps from the user's contacts. */
    birthdaysOnly?: boolean;
  }): Promise<{ events: KnownEvent[]; truncated: boolean }> {
    const all = await this.calendars();
    let chosen: CalendarInfo[];
    if (range.calendarId !== undefined || range.birthdaysOnly) {
      const one = this.knownCalendar(range.calendarId);
      if (one === null) throw new ToolError('That calendar was not found.');
      chosen = [one];
    } else {
      chosen = all.filter((calendar) => calendar.shown || calendar.primary).slice(0, MAX_CALENDARS_PER_LISTING);
    }

    let truncated = all.filter((calendar) => calendar.shown).length > MAX_CALENDARS_PER_LISTING;
    const found: KnownEvent[] = [];
    for (const calendar of chosen) {
      const data = await this.#request<{ items?: RawEvent[]; nextPageToken?: string }>(
        'GET',
        `/calendars/${encodeURIComponent(calendar.id)}/events`,
        {
          query: {
            singleEvents: 'true',
            orderBy: 'startTime',
            timeMin: new Date(range.from).toISOString(),
            timeMax: new Date(range.to).toISOString(),
            maxResults: String(range.limit),
            q: range.query,
            eventTypes: range.birthdaysOnly ? 'birthday' : undefined,
          },
        },
      );
      if (data.nextPageToken !== undefined) truncated = true;
      for (const raw of data.items ?? []) {
        // Google files anniversaries, and the user's own birthday, under the same heading.
        const kind = raw.birthdayProperties?.type;
        if (range.birthdaysOnly && kind !== undefined && kind !== 'birthday') continue;
        const event = this.#remember(calendar, raw);
        if (event !== null) found.push(event);
      }
    }
    found.sort((a, b) => startOf(a) - startOf(b) || a.title.localeCompare(b.title));
    if (found.length > range.limit) truncated = true;
    return { events: found.slice(0, range.limit), truncated };
  }

  /** Reads one event afresh. */
  async event(calendarId: string | undefined, eventId: string): Promise<KnownEvent> {
    const calendar = await this.#calendar(calendarId);
    const raw = await this.#request<RawEvent>('GET', eventPath(calendar.id, eventId));
    const event = this.#remember(calendar, raw);
    if (event === null) throw new ToolError('That event has been deleted.');
    return event;
  }

  async create(calendarId: string | undefined, draft: EventDraft): Promise<KnownEvent> {
    const calendar = await this.#calendar(calendarId);
    const raw = await this.#request<RawEvent>('POST', `/calendars/${encodeURIComponent(calendar.id)}/events`, {
      query: { sendUpdates: 'none' },
      body: {
        summary: draft.title,
        ...toRawTimes(draft.start, draft.end),
        ...(draft.location === undefined ? {} : { location: draft.location }),
        ...(draft.description === undefined ? {} : { description: draft.description }),
        ...(draft.repeats === undefined ? {} : { recurrence: [`RRULE:${draft.repeats}`] }),
      },
    });
    return this.#remember(calendar, raw)!;
  }

  /** Changes an event, provided it is still as it was when last seen. Nobody is emailed. */
  async update(calendarId: string | undefined, eventId: string, changes: EventChanges): Promise<KnownEvent> {
    const calendar = await this.#calendar(calendarId);
    const before = this.#events.get(key(calendar.id, eventId)) ?? (await this.event(calendar.id, eventId));
    const times =
      changes.start === undefined && changes.end === undefined
        ? {}
        : toRawTimes(changes.start ?? before.start, changes.end ?? before.end);
    const raw = await this.#request<RawEvent>('PATCH', eventPath(calendar.id, eventId), {
      query: { sendUpdates: 'none' },
      etag: before.etag,
      body: {
        ...(changes.title === undefined ? {} : { summary: changes.title }),
        ...(changes.location === undefined ? {} : { location: changes.location }),
        ...(changes.description === undefined ? {} : { description: changes.description }),
        ...times,
      },
    });
    return this.#remember(calendar, raw)!;
  }

  /** Deletes an event, provided it is still as it was when last seen. Nobody is emailed. */
  async remove(calendarId: string | undefined, eventId: string): Promise<void> {
    const calendar = await this.#calendar(calendarId);
    const before = this.#events.get(key(calendar.id, eventId)) ?? (await this.event(calendar.id, eventId));
    await this.#request<null>('DELETE', eventPath(calendar.id, eventId), {
      query: { sendUpdates: 'none' },
      etag: before.etag,
    });
    this.#events.delete(key(calendar.id, eventId));
  }

  /** Adds people to an event. Google emails each of them an invitation. */
  async invite(calendarId: string | undefined, eventId: string, emails: string[]): Promise<KnownEvent> {
    const calendar = await this.#calendar(calendarId);
    // The full guest list is needed, and a listing may have left some of it out.
    const raw = await this.#request<RawEvent>('GET', eventPath(calendar.id, eventId));
    const existing = raw.attendees ?? [];
    const already = new Set(existing.map((guest) => guest.email?.toLowerCase()));
    const added = emails.filter((email) => !already.has(email.toLowerCase())).map((email) => ({ email }));
    const updated = await this.#request<RawEvent>('PATCH', eventPath(calendar.id, eventId), {
      query: { sendUpdates: 'all' },
      etag: raw.etag ?? null,
      body: { attendees: [...existing, ...added] },
    });
    return this.#remember(calendar, updated)!;
  }

  async #calendar(id: string | undefined): Promise<CalendarInfo> {
    await this.calendars();
    const calendar = this.knownCalendar(id);
    if (calendar === null) throw new ToolError('That calendar was not found.');
    return calendar;
  }

  /** Converts Google's form of an event to ours and keeps it for later reference. */
  #remember(calendar: CalendarInfo, raw: RawEvent): KnownEvent | null {
    if (typeof raw.id !== 'string') return null;
    if (raw.status === 'cancelled') {
      this.#events.delete(key(calendar.id, raw.id));
      return null;
    }
    const allDay = raw.start?.date !== undefined;
    const start = raw.start?.date ?? raw.start?.dateTime;
    const rawEnd = raw.end?.date ?? raw.end?.dateTime;
    if (start === undefined || rawEnd === undefined) return null;

    const guests = (raw.attendees ?? [])
      .filter((guest) => guest.self !== true && guest.resource !== true && typeof guest.email === 'string')
      .map((guest) => guest.email!.slice(0, 200));
    const organizedByMe = raw.organizer === undefined || raw.organizer.self === true;
    const event: KnownEvent = {
      id: raw.id,
      calendarId: calendar.id,
      calendarName: calendar.name,
      title: clip(raw.summary, TITLE_LIMIT) ?? '(no title)',
      start,
      end: allDay ? addDays(rawEnd, -1) : rawEnd,
      allDay,
      location: clip(raw.location, LOCATION_LIMIT),
      description: clip(raw.description, DESCRIPTION_LIMIT),
      organizer: organizedByMe ? null : clip(raw.organizer?.email ?? raw.organizer?.displayName, 200),
      organizedByMe,
      guests: guests.slice(0, MAX_GUESTS_SHOWN),
      repeating: raw.recurringEventId !== undefined || raw.recurrence !== undefined,
      etag: raw.etag ?? null,
      wholeSeries: raw.recurrence !== undefined,
    };
    // Oldest out first, so the store cannot grow without limit.
    this.#events.delete(key(calendar.id, raw.id));
    this.#events.set(key(calendar.id, raw.id), event);
    if (this.#events.size > MAX_REMEMBERED_EVENTS) {
      this.#events.delete(this.#events.keys().next().value!);
    }
    return event;
  }

  async #request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    options: { query?: Record<string, string | undefined>; body?: unknown; etag?: string | null } = {},
    retried = false,
  ): Promise<T> {
    const token = await this.#account.accessToken(retried);
    const url = new URL(this.#endpoints.calendar + path);
    for (const [name, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(name, value);
    }
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(options.etag ? { 'if-match': options.etag } : {}),
        },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        // The token must never follow a redirect to some other host.
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new ToolError('Could not reach Google Calendar.');
    }
    // An access token can be withdrawn early; ask for a new one once.
    if (response.status === 401 && !retried) return this.#request(method, path, options, true);
    if (response.status === 204) return null as T;
    const data: unknown = await response.json().catch(() => null);
    if (response.ok && data !== null) return data as T;
    throw new ToolError(explain(response.status, data));
  }
}

const key = (calendarId: string, eventId: string): string => `${calendarId}\n${eventId}`;

const eventPath = (calendarId: string, eventId: string): string =>
  `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`;

function startOf(event: CalendarEvent): number {
  return new Date(event.allDay ? `${event.start}T00:00:00` : event.start).getTime();
}

/** Plain words for a refusal. Google's own wording is not passed on. */
function explain(status: number, data: unknown): string {
  const reason = (data as { error?: { errors?: Array<{ reason?: string }>; status?: string } } | null)?.error;
  const code = reason?.errors?.[0]?.reason ?? reason?.status ?? '';
  switch (status) {
    case 400:
      return 'Google Calendar did not accept those details.';
    case 401:
      return 'Google no longer accepts the sign-in. Connect the calendar again.';
    case 403:
      if (/insufficient/i.test(code)) {
        return 'The calendar is connected for reading only. The user can reconnect it on the Calendar screen to allow changes.';
      }
      if (/rateLimit|quota/i.test(code)) return 'Google Calendar is busy right now. Try again in a minute.';
      if (code === 'forbiddenForNonOrganizer') return 'Only the person who created that event can change it.';
      return 'Google Calendar refused that request.';
    case 404:
      return 'That event or calendar was not found.';
    case 410:
      return 'That event has already been deleted.';
    case 412:
      return 'The event was changed a moment ago. Look it up again before changing it.';
    default:
      return status === 429 || status >= 500
        ? 'Google Calendar is busy right now. Try again in a minute.'
        : 'Google Calendar refused that request.';
  }
}
