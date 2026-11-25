import type { CalendarEvent } from '@assistant/protocol';
import { core } from '../lib/core';
import { formatClock, formatDay } from '../lib/format';
import { useGoogle } from '../lib/useGoogle';
import { useList } from '../lib/useList';
import type { SectionId } from '../sections';

const button = 'btn btn-sm';

/**
 * What is coming up on your Google Calendar. Connecting it is done under
 * Settings. Event text is written by whoever created the event, so it is
 * always shown as plain text.
 */
export function CalendarPage({ onOpen }: { onOpen: (section: SectionId) => void }) {
  const google = useGoogle();
  const status = google.status;

  return (
    <div className="page">
      <h1 className="page-title">Calendar</h1>
      {google.error && (
        <p className="mt-3 text-bad" role="alert">
          {google.error}
        </p>
      )}
      {status?.problem && (
        <p className="mt-3 text-warn" role="status">
          {status.problem}
        </p>
      )}
      {status === null ? (
        !google.error && <p className="mt-6 text-muted">Loading…</p>
      ) : status.connected ? (
        <Agenda />
      ) : (
        <div className="sheet mt-6 flex flex-wrap items-center gap-3" data-testid="calendar-not-connected">
          <p className="min-w-0 flex-1">
            {status.connecting
              ? 'Waiting for you to finish signing in to Google in your browser…'
              : 'No calendar is connected. Google Calendar is connected under Settings.'}
          </p>
          <button type="button" onClick={() => onOpen('settings')} className={button}>
            Open Settings
          </button>
        </div>
      )}
    </div>
  );
}

function Agenda() {
  const agenda = useList<CalendarEvent>(['calendar', 'google'], async () => (await core.call('calendar.agenda', {})).events);
  const today = localDay(new Date().toISOString());
  const days = groupByDay(agenda.items, today);

  return (
    <>
      <div className="mt-6 flex items-center justify-between">
        <h2 className="section-title">Next two weeks</h2>
        <button type="button" onClick={agenda.reload} className={button}>
          Refresh
        </button>
      </div>
      {agenda.error && (
        <p className="mt-2 text-bad" role="alert">
          {agenda.error}
        </p>
      )}
      {agenda.loading ? (
        <p className="mt-2 text-muted">Loading…</p>
      ) : days.length === 0 ? (
        !agenda.error && <p className="mt-2 text-muted">Nothing in the next two weeks.</p>
      ) : (
        <div data-testid="agenda">
          {days.map(([day, events]) => (
            <section key={day} className="mt-4" aria-label={day} data-tone={day === today ? 'sky' : undefined}>
              <h3 className="text-lg text-soft">{day === today ? 'Today' : formatDay(day)}</h3>
              <ul className="sheet timed mt-1.5">
                {events.map((event) => (
                  <EventRow key={`${event.calendarId}/${event.id}`} event={event} />
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}

export function EventRow({ event }: { event: CalendarEvent }) {
  const details = [
    event.location,
    event.calendarName,
    event.organizer ? `from ${event.organizer}` : null,
    event.guests.length > 0 ? `${event.guests.length} other ${event.guests.length === 1 ? 'person' : 'people'}` : null,
    event.repeating ? 'repeats' : null,
  ].filter(Boolean);
  return (
    <li className="row" data-testid="calendar-event">
      <span className="time">{event.allDay ? 'All day' : `${formatClock(event.start)} – ${formatClock(event.end)}`}</span>
      <div className="min-w-0">
        <p className="selectable">{event.title}</p>
        {details.length > 0 && <p className="meta selectable">{details.join(' · ')}</p>}
      </div>
    </li>
  );
}

/** The local calendar day of a date or a date-time, as YYYY-MM-DD. */
function localDay(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  const pad = (part: number): string => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Events under the day they start on; one that began earlier is listed under today. */
function groupByDay(events: CalendarEvent[], today: string): Array<[string, CalendarEvent[]]> {
  const days = new Map<string, CalendarEvent[]>();
  for (const event of events) {
    const started = localDay(event.start);
    const day = started < today ? today : started;
    days.set(day, [...(days.get(day) ?? []), event]);
  }
  return [...days].sort(([a], [b]) => a.localeCompare(b));
}
