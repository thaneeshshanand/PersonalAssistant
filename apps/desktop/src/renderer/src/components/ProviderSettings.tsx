import { useState, type FormEvent } from 'react';
import type { ProviderInfo } from '@assistant/protocol';
import { core } from '../lib/core';
import { errorMessage } from '../lib/format';
import { useProviders } from '../lib/useProviders';

const WHERE: Record<string, string> = {
  anthropic: 'Create one in the Anthropic Console, under API keys.',
  openai: 'Create one on the OpenAI platform, under API keys.',
  google: 'Create one in Google AI Studio, under API keys.',
};

/**
 * Connecting the providers that are reached with an API key. A key can be
 * saved or removed here but is never shown again: this page only ever learns
 * whether one is stored.
 */
export function ProviderSettings() {
  const { providers, error } = useProviders();
  const keyed = providers.filter((provider) => provider.kind === 'api-key');

  return (
    <section className="mt-8" aria-labelledby="providers-heading">
      <h2 id="providers-heading" className="text-xs font-medium uppercase tracking-wide text-muted">
        Other model providers
      </h2>
      <p className="mt-1 text-[11px] text-muted">
        The assistant can also use these with an API key, which each provider bills for separately. A key is
        checked with the provider, stored encrypted and never shown again. A new provider is not sent anything
        from your calendar or files until you allow it under Permissions, where you also set the order they are
        tried in.
      </p>
      {error && (
        <p className="mt-2 text-bad" role="alert">
          {error}
        </p>
      )}
      <ul className="mt-2 rounded-lg border border-line" data-testid="provider-keys">
        {keyed.map((provider) => (
          <ProviderKeyRow key={provider.id} provider={provider} />
        ))}
      </ul>
    </section>
  );
}

function ProviderKeyRow({ provider }: { provider: ProviderInfo }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = (action: () => Promise<unknown>): void => {
    setError(null);
    setBusy(true);
    action()
      .then(() => setKey(''))
      .catch((cause: unknown) => setError(errorMessage(cause)))
      .finally(() => setBusy(false));
  };
  const save = (event: FormEvent): void => {
    event.preventDefault();
    const value = key.trim();
    if (value) run(() => core.call('providers.setKey', { id: provider.id, key: value }));
  };

  const status = !provider.hasKey
    ? 'Not connected.'
    : provider.ready
      ? 'Connected.'
      : provider.enabled
        ? `Key saved. ${provider.problem ?? ''}`
        : 'Key saved. Switched off under Permissions.';

  return (
    <li className="border-b border-line px-4 py-3 last:border-b-0" data-testid={`provider-key-${provider.id}`}>
      <div className="flex items-baseline justify-between gap-4">
        <p>{provider.label}</p>
        <p className={`text-[11px] ${provider.ready ? 'text-ok' : 'text-muted'}`} data-testid="provider-status">
          {status}
        </p>
      </div>
      <form onSubmit={save} className="mt-2 flex items-center gap-2" aria-label={`${provider.label} key`}>
        <input
          type="password"
          value={key}
          onChange={(event) => setKey(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          placeholder={provider.hasKey ? 'Paste a new key to replace the saved one…' : 'Paste an API key…'}
          aria-label={`${provider.label} API key`}
          className="min-w-0 flex-1 rounded-md border border-line bg-canvas px-2.5 py-1.5 outline-none focus:border-accent"
        />
        <button
          type="submit"
          disabled={busy || key.trim().length === 0}
          className="rounded-md bg-accent px-3 py-1.5 font-medium text-white disabled:opacity-40"
        >
          {busy ? 'Checking…' : 'Save'}
        </button>
        {provider.hasKey && (
          <button
            type="button"
            disabled={busy}
            onClick={() => run(() => core.call('providers.clearKey', { id: provider.id }))}
            className="rounded-md border border-line px-3 py-1.5 hover:bg-line/50 disabled:opacity-50"
          >
            Remove key
          </button>
        )}
      </form>
      {!provider.hasKey && <p className="mt-1.5 text-[11px] text-muted">{WHERE[provider.id]}</p>}
      {error && (
        <p className="mt-2 text-bad" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}
