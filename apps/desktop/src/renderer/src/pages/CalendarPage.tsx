import { useState, type FormEvent } from 'react';
import type { CalendarAccess, CalendarEvent, GoogleStatus } from '@assistant/protocol';
import { core } from '../lib/core';
import { errorMessage, formatClock, formatDay } from '../lib/format';
import { useGoogle } from '../lib/useGoogle';
import { useList } from '../lib/useList';

const button = 'rounded-md border border-line px-2.5 py-1 hover:bg-line/50';

/**
 * Your Google Calendar: connecting it, and what is coming up. Event text is
 * written by whoever created the event, so it is always shown as plain text.
 */
export function CalendarPage() {
  const google = useGoogle();
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const status = google.status;

  const connect = (params: { clientId?: string; clientSecret?: string; access: CalendarAccess }): void => {
    setError(null);
    setWaiting(true);
    core
      .call('google.connect', params)
      .catch((cause: unknown) => setError(errorMessage(cause)))
      .finally(() => {
        setWaiting(false);
        google.reload();
      });
  };

  return (
    <div className="mx-auto max-w-2xl px-10 py-8">
      <h1 className="text-lg font-semibold">Calendar</h1>
      {(error ?? google.error) && (
        <p className="mt-3 text-bad" role="alert">
          {error ?? google.error}
        </p>
      )}
      {status?.problem && (
        <p className="mt-3 text-warn" role="status" data-testid="google-problem">
          {status.problem}
        </p>
      )}
      {status === null ? (
        !google.error && <p className="mt-6 text-muted">Loading…</p>
      ) : waiting || status.connecting ? (
        <div className="mt-6 rounded-lg border border-line px-4 py-3" data-testid="google-waiting">
          <p>Waiting for you to finish signing in to Google in your browser…</p>
          <button type="button" onClick={() => void core.call('google.cancelConnect', {})} className={`mt-3 ${button}`}>
            Cancel
          </button>
        </div>
      ) : status.connected ? (
        <Connected status={status} onConnect={connect} onError={setError} />
      ) : (
        <Setup status={status} onConnect={connect} />
      )}
    </div>
  );
}

function Setup({
  status,
  onConnect,
}: {
  status: GoogleStatus;
  onConnect: (params: { clientId?: string; clientSecret?: string; access: CalendarAccess }) => void;
}) {
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [access, setAccess] = useState<CalendarAccess>('read-write');
  const [replacing, setReplacing] = useState(false);
  const needsClient = !status.hasClient || replacing;

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    onConnect({
      access,
      ...(needsClient ? { clientId: clientId.trim() } : {}),
      ...(needsClient && clientSecret.trim() !== '' ? { clientSecret: clientSecret.trim() } : {}),
    });
  };

  return (
    <form onSubmit={submit} className="mt-4" aria-label="Connect Google Calendar" data-testid="google-setup">
      <p className="text-muted">
        Connect your Google Calendar so the assistant can see your events and, if you choose, add and change them.
        It needs a Google sign-in client of your own, which takes about ten minutes to create. The steps are in{' '}
        <code>docs/GOOGLE_SETUP.md</code> in this project.
      </p>

      <div className="mt-4 rounded-lg border border-line px-4 py-3">
        {needsClient ? (
          <div className="flex flex-col gap-2">
            <label className="flex items-center gap-3">
              <span className="w-28 shrink-0 text-muted">Client ID</span>
              <input
                value={clientId}
                onChange={(event) => setClientId(event.target.value)}
                spellCheck={false}
                autoComplete="off"
                placeholder="…apps.googleusercontent.com"
                className="selectable min-w-0 flex-1 rounded-md border border-line bg-canvas px-2.5 py-1.5 outline-none focus:border-accent"
              />
            </label>
            <label className="flex items-center gap-3">
              <span className="w-28 shrink-0 text-muted">Client secret</span>
              <input
                type="password"
                value={clientSecret}
                onChange={(event) => setClientSecret(event.target.value)}
                spellCheck={false}
                autoComplete="off"
                className="min-w-0 flex-1 rounded-md border border-line bg-canvas px-2.5 py-1.5 outline-none focus:border-accent"
              />
            </label>
          </div>
        ) : (
          <p className="flex items-center justify-between gap-3">
            <span>Using the client you entered earlier.</span>
            <button type="button" onClick={() => setReplacing(true)} className={button}>
              Use a different client
            </button>
          </p>
        )}

        <fieldset className="mt-4">
          <legend className="text-muted">The assistant may</legend>
          <label className="mt-1.5 flex items-center gap-2.5">
            <input type="radio" name="access" checked={access === 'read'} onChange={() => setAccess('read')} />
            <span>Read my calendar</span>
          </label>
          <label className="mt-1 flex items-center gap-2.5">
            <input type="radio" name="access" checked={access === 'read-write'} onChange={() => setAccess('read-write')} />
            <span>Read and change my calendar</span>
          </label>
          <p className="mt-1.5 text-[11px] text-muted">
            Either way, Permissions decides what it does by itself: adding or changing an event asks you first, and
            deleting one always does.
          </p>
        </fieldset>

        <button
          type="submit"
          disabled={needsClient && clientId.trim() === ''}
          className="mt-4 rounded-md bg-accent px-3 py-1.5 font-medium text-white disabled:opacity-40"
        >
          Connect
        </button>
        <p className="mt-2 text-[11px] text-muted">
          Your browser opens on Google's own sign-in page. The assistant never sees your Google password.
        </p>
      </div>
    </form>
  );
}

function Connected({
  status,
  onConnect,
  onError,
}: {
  status: GoogleStatus;
  onConnect: (params: { access: CalendarAccess }) => void;
  onError: (message: string | null) => void;
}) {
  const agenda = useList<CalendarEvent>(['calendar', 'google'], async () => (await core.call('calendar.agenda', {})).events);
  const today = localDay(new Date().toISOString());
  const days = groupByDay(agenda.items, today);

  const disconnect = (): void => {
    onError(null);
    core.call('google.disconnect', {}).catch((cause: unknown) => onError(errorMessage(cause)));
  };

  return (
    <>
      <div className="mt-4 flex items-center gap-3 rounded-lg border border-line px-4 py-3" data-testid="google-connected">
        <div className="min-w-0 flex-1">
          <p className="selectable">Connected{status.account ? ` as ${status.account}` : ''}</p>
          <p className="mt-0.5 text-[11px] text-muted">
            {status.access === 'read'
              ? 'The assistant can read this calendar but not change it.'
              : 'The assistant can read this calendar and, with your approval, change it.'}
          </p>
        </div>
        {status.access === 'read' && (
          <button type="button" onClick={() => onConnect({ access: 'read-write' })} className={button}>
            Allow changes
          </button>
        )}
        <button type="button" onClick={disconnect} className={button}>
          Disconnect
        </button>
      </div>

      <div className="mt-6 flex items-center justify-between">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted">Next two weeks</h2>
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
            <section key={day} className="mt-3" aria-label={day}>
              <h3 className="text-[12px] font-medium">{day === today ? 'Today' : formatDay(day)}</h3>
              <ul className="mt-1 rounded-lg border border-line">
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
    <li className="flex items-baseline gap-3 border-b border-line px-4 py-2.5 last:border-b-0" data-testid="calendar-event">
      <span className="w-24 shrink-0 tabular-nums text-muted">
        {event.allDay ? 'All day' : `${formatClock(event.start)} – ${formatClock(event.end)}`}
      </span>
      <div className="min-w-0 flex-1">
        <p className="selectable">{event.title}</p>
        {details.length > 0 && <p className="selectable mt-0.5 text-[11px] text-muted">{details.join(' · ')}</p>}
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
