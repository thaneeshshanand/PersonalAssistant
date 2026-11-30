import { core } from '../lib/core';
import { useGoogle } from '../lib/useGoogle';

/** Accounts outside this computer that the assistant has been given access to. */
export function ConnectedAccountsSection({ onError }: { onError: (cause: unknown) => void }) {
  const google = useGoogle();
  const status = google.status;
  return (
    <section className="mt-7" aria-label="Connected accounts">
      <h2 className="section-title">Connected accounts</h2>
      <div className="sheet mt-2 flex items-center gap-4" data-testid="connected-google">
        <div className="min-w-0 flex-1">
          <p>Google Calendar</p>
          <p className="meta selectable">
            {status === null
              ? 'Checking…'
              : status.connected
                ? `${status.account ?? 'Connected'} · ${status.access === 'read' ? 'reading only' : 'reading and changing'}`
                : 'Not connected. Connect it under Settings.'}
          </p>
        </div>
        {status?.connected && (
          <button
            type="button"
            onClick={() => void core.call('google.disconnect', {}).catch(onError)}
            className="btn btn-sm"
          >
            Disconnect
          </button>
        )}
      </div>
    </section>
  );
}
