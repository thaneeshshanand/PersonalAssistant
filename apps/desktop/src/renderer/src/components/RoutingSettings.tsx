import { useEffect, useId, useState } from 'react';
import { Effort, type RoutingEntries, type Tier } from '@assistant/protocol';
import { core } from '../lib/core';
import { engineLabel, errorMessage } from '../lib/format';
import { useList } from '../lib/useList';
import { useProviders } from '../lib/useProviders';

export const TIERS: Array<{ id: Tier; label: string; example: string; effort: Effort }> = [
  { id: 'quick', label: 'Quick', example: 'Add a todo, check what is due', effort: 'low' },
  { id: 'standard', label: 'Standard', example: 'Reschedule a few items, summarise a file', effort: 'medium' },
  { id: 'complex', label: 'Complex', example: 'Plan a week, review everything', effort: 'high' },
  { id: 'deep', label: 'Deep', example: 'Open-ended analysis; "think hard about…"', effort: 'xhigh' },
];

const EFFORTS = Effort.options;

/** Which model and effort each level of request uses, per provider, and how often each has been used. */
export function RoutingSettings() {
  const { providers } = useProviders();
  // Only providers that could answer have a table worth editing.
  const usable = providers.filter((provider) => provider.kind !== 'api-key' || provider.hasKey);
  const [chosen, setChosen] = useState<string | null>(null);
  const selected = usable.find((provider) => provider.id === chosen) ?? usable[0];
  const providerId = selected?.id ?? null;

  const routing = useList<{ provider: string; table: RoutingEntries }>(
    ['routing', 'providers'],
    async () => (providerId === null ? [] : [await core.call('routing.get', { provider: providerId })]),
  );
  const [models, setModels] = useState<string[]>([]);
  const usage = useList<{ engine: string | null; tier: Tier | null; model: string; effort: string | null; replies: number }>(
    'activity',
    async () => (await core.call('usage.summary', { days: 30 })).rows,
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const listId = useId();
  const current = routing.items[0]?.provider === providerId ? routing.items[0] : undefined;

  // The table and the list of model names follow the selected provider.
  const reload = routing.reload;
  useEffect(() => {
    reload();
    setModels([]);
    if (providerId === null) return;
    let stale = false;
    core.call('providers.models', { id: providerId }).then(
      (result) => {
        if (!stale) setModels(result.models);
      },
      // Without the list, a model name can still be typed.
      () => {},
    );
    return () => {
      stale = true;
    };
  }, [providerId, reload]);

  const save = (tier: Tier, model: string, effort: Effort): void => {
    const trimmed = model.trim();
    if (!trimmed || providerId === null) return;
    setError(null);
    core
      .call('routing.set', { provider: providerId, tier, model: trimmed, effort })
      .catch((cause: unknown) => setError(errorMessage(cause)));
  };
  const reset = (): void => {
    if (providerId === null) return;
    setError(null);
    setBusy(true);
    core
      .call('routing.reset', { provider: providerId })
      .catch((cause: unknown) => setError(errorMessage(cause)))
      .finally(() => setBusy(false));
  };

  return (
    <>
      <section className="mt-8" aria-labelledby="routing-heading">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="routing-heading" className="text-xs font-medium uppercase tracking-wide text-muted">
            Model routing
          </h2>
          <div className="flex items-center gap-2">
            {usable.length > 1 && (
              <select
                value={providerId ?? ''}
                onChange={(event) => setChosen(event.target.value)}
                aria-label="Provider"
                data-testid="routing-provider"
                className="rounded-md border border-line bg-canvas px-2 py-0.5 text-[12px]"
              >
                {usable.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.label}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={reset}
              className="rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-line/60 hover:text-ink disabled:opacity-50"
            >
              Reset to defaults
            </button>
          </div>
        </div>
        <p className="mt-1 text-[11px] text-muted">
          Each request is graded and sent to the matching level. Obvious cases are graded instantly; unclear ones
          are graded by the Quick model. You can also pick a level yourself in the chat box.
          {selected && usable.length <= 1 && ` These are the models for ${selected.label}.`}
        </p>
        {error && (
          <p className="mt-2 text-bad" role="alert">
            {error}
          </p>
        )}
        {current && (
          <ul className="mt-2 rounded-lg border border-line" data-testid="routing-table" data-provider={current.provider}>
            {TIERS.map((tier) => (
              <RoutingRow
                key={`${current.provider}-${tier.id}`}
                tier={tier}
                entry={current.table[tier.id]}
                listId={listId}
                onSave={save}
              />
            ))}
          </ul>
        )}
        <datalist id={listId}>
          {models.map((model) => (
            <option key={model} value={model} />
          ))}
        </datalist>
      </section>

      <section className="mt-8" aria-labelledby="usage-heading">
        <h2 id="usage-heading" className="text-xs font-medium uppercase tracking-wide text-muted">
          Replies by model · last 30 days
        </h2>
        {usage.items.length === 0 ? (
          <p className="mt-2 text-muted">No replies yet.</p>
        ) : (
          <ul className="mt-2 rounded-lg border border-line" data-testid="usage-table">
            {usage.items.map((row) => (
              <li
                key={`${row.engine}-${row.tier}-${row.model}-${row.effort}`}
                className="flex items-baseline gap-4 border-b border-line px-4 py-2 last:border-b-0"
              >
                <span className="w-20 shrink-0 text-muted">{row.tier ?? '—'}</span>
                <span className="selectable min-w-0 flex-1">
                  {engineLabel(row.engine)} · {row.model} · {row.effort ?? '—'}
                </span>
                <span className="shrink-0 tabular-nums">{row.replies}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

/**
 * One level's model and effort. The row keeps its own current values so that
 * two edits made in quick succession are saved together, not one over the
 * other. A level with no model yet shows an empty box to fill in.
 */
function RoutingRow(props: {
  tier: (typeof TIERS)[number];
  entry: { model: string; effort: Effort } | undefined;
  listId: string;
  onSave: (tier: Tier, model: string, effort: Effort) => void;
}) {
  const { tier, entry, onSave } = props;
  const savedModel = entry?.model ?? '';
  const savedEffort = entry?.effort ?? tier.effort;
  const [model, setModel] = useState(savedModel);
  const [effort, setEffort] = useState<Effort>(savedEffort);

  // Follow changes made elsewhere, such as "Reset to defaults".
  useEffect(() => setModel(savedModel), [savedModel]);
  useEffect(() => setEffort(savedEffort), [savedEffort]);

  const commitModel = (): void => {
    const trimmed = model.trim();
    if (!trimmed) setModel(savedModel);
    else if (trimmed !== savedModel) onSave(tier.id, trimmed, effort);
  };

  return (
    <li className="flex items-center gap-3 border-b border-line px-4 py-2.5 last:border-b-0">
      <div className="min-w-0 flex-1">
        <p>{tier.label}</p>
        <p className="text-[11px] text-muted">{tier.example}</p>
      </div>
      <input
        value={model}
        list={props.listId}
        aria-label={`${tier.label} model`}
        placeholder="Choose a model"
        spellCheck={false}
        onChange={(event) => setModel(event.target.value)}
        onBlur={commitModel}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
        className="selectable w-44 rounded-md border border-line bg-canvas px-2 py-1 outline-none focus:border-accent"
      />
      <select
        value={effort}
        aria-label={`${tier.label} effort`}
        onChange={(event) => {
          const next = event.target.value as Effort;
          setEffort(next);
          const name = model.trim() || savedModel;
          if (name) onSave(tier.id, name, next);
        }}
        className="rounded-md border border-line bg-canvas px-2 py-1"
      >
        {EFFORTS.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </li>
  );
}
