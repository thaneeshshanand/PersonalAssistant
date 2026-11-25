import { useState, type FormEvent } from 'react';
import type { CalendarAccess, GoogleStatus } from '@assistant/protocol';
import { core } from '../lib/core';
import { errorMessage } from '../lib/format';
import { useGoogle } from '../lib/useGoogle';

const button = 'btn btn-sm';

/** Connecting Google Calendar, widening what the assistant may do with it, and disconnecting. */
export function CalendarSettings() {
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

  const disconnect = (): void => {
    setError(null);
    core.call('google.disconnect', {}).catch((cause: unknown) => setError(errorMessage(cause)));
  };

  return (
    <section className="mt-8" aria-labelledby="calendar-heading" data-testid="calendar-settings">
      <h2 id="calendar-heading" className="section-title">
        Google Calendar
      </h2>
      {(error ?? google.error) && (
        <p className="mt-2 text-bad" role="alert">
          {error ?? google.error}
        </p>
      )}
      {status?.problem && (
        <p className="mt-2 text-warn" role="status" data-testid="google-problem">
          {status.problem}
        </p>
      )}
      {status === null ? (
        !google.error && <p className="mt-2 text-muted">Loading…</p>
      ) : waiting || status.connecting ? (
        <div className="sheet mt-2" data-testid="google-waiting">
          <p>Waiting for you to finish signing in to Google in your browser…</p>
          <button type="button" onClick={() => void core.call('google.cancelConnect', {})} className={`mt-3 ${button}`}>
            Cancel
          </button>
        </div>
      ) : status.connected ? (
        <div className="sheet mt-2 flex flex-wrap items-center gap-3" data-testid="google-connected">
          <div className="min-w-0 flex-1">
            <p className="selectable">Connected{status.account ? ` as ${status.account}` : ''}</p>
            <p className="meta">
              {status.access === 'read'
                ? 'The assistant can read this calendar but not change it.'
                : 'The assistant can read this calendar and, with your approval, change it.'}
            </p>
          </div>
          {status.access === 'read' && (
            <button type="button" onClick={() => connect({ access: 'read-write' })} className={button}>
              Allow changes
            </button>
          )}
          <button type="button" onClick={disconnect} className={button}>
            Disconnect
          </button>
        </div>
      ) : (
        <Setup status={status} onConnect={connect} />
      )}
    </section>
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
    <form onSubmit={submit} className="mt-2" aria-label="Connect Google Calendar" data-testid="google-setup">
      <p className="text-muted">
        Connect your Google Calendar so the assistant can see your events and, if you choose, add and change them.
        It needs a Google sign-in client of your own, which takes about ten minutes to create. The steps are in{' '}
        <code>docs/GOOGLE_SETUP.md</code> in this project.
      </p>

      <div className="sheet mt-4 px-5 py-4">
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
                className="field selectable min-w-0 flex-1"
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
                className="field min-w-0 flex-1"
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
          <p className="meta mt-1.5">
            Either way, Permissions decides what it does by itself: adding or changing an event asks you first, and
            deleting one always does.
          </p>
        </fieldset>

        <button
          type="submit"
          disabled={needsClient && clientId.trim() === ''}
          className="btn btn-primary mt-4"
        >
          Connect
        </button>
        <p className="meta mt-2">
          Your browser opens on Google's own sign-in page. The assistant never sees your Google password.
        </p>
      </div>
    </form>
  );
}
