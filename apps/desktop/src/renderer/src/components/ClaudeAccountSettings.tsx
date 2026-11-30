import { useEffect, useState, type FormEvent } from 'react';
import { type ClaudeAuthState } from '@assistant/protocol';
import { core } from '../lib/core';
import { errorMessage } from '../lib/format';
import { ErrorNote } from './ErrorNote';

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
        <ErrorNote error={error} className="mt-2" />
      </div>
    </section>
  );
}
