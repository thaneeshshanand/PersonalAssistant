import { useEffect, useState, type FormEvent } from 'react';
import type { ClaudeAuthState, HostSettings } from '@assistant/protocol';
import { core, host } from '../lib/core';
import { errorMessage } from '../lib/format';

/**
 * How the assistant signs in to Claude. A token can be saved or removed here
 * but is never shown again: the page only ever learns which kind is in use.
 */
export function ClaudeAccountSettings() {
  const [auth, setAuth] = useState<ClaudeAuthState | null>(null);
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    core.call('claude.auth.get', {}).then(setAuth, (cause: unknown) => setError(errorMessage(cause)));
  }, []);

  const save = (event: FormEvent): void => {
    event.preventDefault();
    const value = token.trim();
    if (!value) return;
    setError(null);
    core
      .call('claude.auth.setToken', { token: value })
      .then((state) => {
        setAuth(state);
        setToken('');
      })
      .catch((cause: unknown) => setError(errorMessage(cause)));
  };

  const remove = (): void => {
    setError(null);
    core.call('claude.auth.clearToken', {}).then(setAuth, (cause: unknown) => setError(errorMessage(cause)));
  };

  return (
    <section className="mt-8" aria-labelledby="claude-heading">
      <h2 id="claude-heading" className="text-xs font-medium uppercase tracking-wide text-muted">
        Claude account
      </h2>
      <div className="mt-2 rounded-lg border border-line px-4 py-3" data-testid="claude-account">
        <p data-testid="claude-auth-mode">
          {auth === null
            ? 'Checking…'
            : auth.mode === 'token'
              ? 'Using a sign-in of its own, kept by this app.'
              : 'Using the Claude Code sign-in already on this Mac.'}
        </p>
        <p className="mt-1 text-[11px] text-muted">
          To give the assistant a sign-in of its own, run <code>claude setup-token</code> in Terminal and paste the
          result here. It is stored encrypted and never shown again.
        </p>
        <form onSubmit={save} className="mt-3 flex items-center gap-2" aria-label="Claude sign-in">
          <input
            type="password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste a token…"
            aria-label="Claude token"
            className="min-w-0 flex-1 rounded-md border border-line bg-canvas px-2.5 py-1.5 outline-none focus:border-accent"
          />
          <button
            type="submit"
            disabled={token.trim().length === 0}
            className="rounded-md bg-accent px-3 py-1.5 font-medium text-white disabled:opacity-40"
          >
            Save
          </button>
          {auth?.mode === 'token' && (
            <button type="button" onClick={remove} className="rounded-md border border-line px-3 py-1.5 hover:bg-line/50">
              Remove token
            </button>
          )}
        </form>
        {error && (
          <p className="mt-2 text-bad" role="alert">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}

/** Settings of the app itself rather than the assistant. */
export function AppSettings() {
  const [settings, setSettings] = useState<HostSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    host.call('host.settings.get', {}).then(setSettings, (cause: unknown) => setError(errorMessage(cause)));
  }, []);

  const toggle = (enabled: boolean): void => {
    setError(null);
    host
      .call('host.settings.setStartAtLogin', { enabled })
      .then(setSettings, (cause: unknown) => setError(errorMessage(cause)));
  };

  return (
    <section className="mt-8" aria-labelledby="app-heading">
      <h2 id="app-heading" className="text-xs font-medium uppercase tracking-wide text-muted">
        App
      </h2>
      <div className="mt-2 rounded-lg border border-line px-4 py-3" data-testid="app-settings">
        <label className="flex items-center gap-2.5">
          <input
            type="checkbox"
            checked={settings?.startAtLogin ?? false}
            disabled={settings === null || !settings.packaged}
            onChange={(event) => toggle(event.target.checked)}
          />
          <span>Start at login</span>
        </label>
        <p className="mt-1 text-[11px] text-muted">
          {settings !== null && !settings.packaged
            ? 'Available once the app is installed. This copy is running from source.'
            : 'Opens quietly in the menu bar when you log in, so reminders and scheduled tasks are not missed.'}
        </p>
        {error && (
          <p className="mt-2 text-bad" role="alert">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
