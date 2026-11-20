import { useEffect, useState, type FormEvent } from 'react';
import type { Appearance, ClaudeAuthState, HostSettings } from '@assistant/protocol';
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
      <h2 id="claude-heading" className="section-title">
        Claude account
      </h2>
      <div className="sheet mt-2" data-testid="claude-account">
        <p data-testid="claude-auth-mode">
          {auth === null
            ? 'Checking…'
            : auth.mode === 'token'
              ? 'Using a sign-in of its own, kept by this app.'
              : 'Using the Claude Code sign-in already on this Mac.'}
        </p>
        <p className="meta mt-1">
          To give the assistant a sign-in of its own, run <code>claude setup-token</code> in Terminal and paste the
          result here. It is stored encrypted and never shown again.
        </p>
        <form onSubmit={save} className="mt-3 flex items-center gap-2.5" aria-label="Claude sign-in">
          <input
            type="password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste a token…"
            aria-label="Claude token"
            className="field min-w-0 flex-1"
          />
          <button
            type="submit"
            disabled={token.trim().length === 0}
            className="btn btn-primary"
          >
            Save
          </button>
          {auth?.mode === 'token' && (
            <button type="button" onClick={remove} className="btn">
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

/** The looks the window can wear, by the names they have in this app. */
const APPEARANCES: Array<{ value: Appearance; label: string; hint: string }> = [
  { value: 'system', label: 'Match macOS', hint: 'Light when your Mac is in light mode, dark when it is in dark mode' },
  { value: 'light', label: 'Whiteboard', hint: 'Always the light look' },
  { value: 'dark', label: 'Chalkboard', hint: 'Always the dark look' },
];

/** Settings of the app itself rather than the assistant. */
export function AppSettings() {
  const [settings, setSettings] = useState<HostSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    host.call('host.settings.get', {}).then(setSettings, (cause: unknown) => setError(errorMessage(cause)));
  }, []);

  const change = (request: Promise<HostSettings>): void => {
    setError(null);
    request.then(setSettings, (cause: unknown) => setError(errorMessage(cause)));
  };

  return (
    <section className="mt-8" aria-labelledby="app-heading">
      <h2 id="app-heading" className="section-title">
        App
      </h2>
      <div className="sheet mt-2 py-0.5" data-testid="app-settings">
        <div className="row flex flex-wrap items-center gap-x-5 gap-y-2">
          <div className="min-w-0 flex-1 basis-60">
            <p>Appearance</p>
            <p className="meta">
              Whiteboard is the light look and Chalkboard the dark one. Match macOS wears whichever your Mac is in.
            </p>
          </div>
          <div role="radiogroup" aria-label="Appearance" className="seg" data-testid="appearance">
            {APPEARANCES.map((option) => {
              const selected = settings?.appearance === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  title={option.hint}
                  disabled={settings === null}
                  onClick={() =>
                    !selected && change(host.call('host.settings.setAppearance', { appearance: option.value }))
                  }
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
        <div className="row">
          <label className="flex items-center gap-3">
            <input
              type="checkbox"
              checked={settings?.startAtLogin ?? false}
              disabled={settings === null || !settings.packaged}
              onChange={(event) =>
                change(host.call('host.settings.setStartAtLogin', { enabled: event.target.checked }))
              }
            />
            <span>Start at login</span>
          </label>
          <p className="meta mt-1">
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
      </div>
    </section>
  );
}
