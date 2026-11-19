import { useEffect, useState } from 'react';
import { Effort, type RoutingTable, type Tier } from '@assistant/protocol';
import { core } from '../lib/core';
import { engineLabel, errorMessage } from '../lib/format';
import { useList } from '../lib/useList';

export const TIERS: Array<{ id: Tier; label: string; example: string }> = [
  { id: 'quick', label: 'Quick', example: 'Add a todo, check what is due' },
  { id: 'standard', label: 'Standard', example: 'Reschedule a few items, summarise a file' },
  { id: 'complex', label: 'Complex', example: 'Plan a week, review everything' },
  { id: 'deep', label: 'Deep', example: 'Open-ended analysis; "think hard about…"' },
];

const EFFORTS = Effort.options;

/** Which model and effort each level of request uses, and how often each has been used. */
export function RoutingSettings() {
  const routing = useList<{ table: RoutingTable; engine: string }>('routing', async () => [
    await core.call('routing.get', {}),
  ]);
  const usage = useList<{ tier: Tier | null; model: string; effort: string | null; replies: number }>(
    'activity',
    async () => (await core.call('usage.summary', { days: 30 })).rows,
  );
  const [error, setError] = useState<string | null>(null);
  const current = routing.items[0];

  const save = (tier: Tier, model: string, effort: Effort): void => {
    const trimmed = model.trim();
    if (!trimmed) return;
    setError(null);
    core.call('routing.set', { tier, model: trimmed, effort }).catch((cause: unknown) => setError(errorMessage(cause)));
  };

  return (
    <>
      <section className="mt-8" aria-labelledby="routing-heading">
        <div className="flex items-baseline justify-between">
          <h2 id="routing-heading" className="text-xs font-medium uppercase tracking-wide text-muted">
            Model routing {current && `· ${engineLabel(current.engine)}`}
          </h2>
          <button
            type="button"
            onClick={() => void core.call('routing.reset', {}).catch((cause: unknown) => setError(errorMessage(cause)))}
            className="rounded px-1.5 py-0.5 text-[11px] text-muted hover:bg-line/60 hover:text-ink"
          >
            Reset to defaults
          </button>
        </div>
        <p className="mt-1 text-[11px] text-muted">
          Each request is graded and sent to the matching level. Obvious cases are graded instantly; unclear ones
          are graded by the Quick model. You can also pick a level yourself in the chat box.
        </p>
        {error && (
          <p className="mt-2 text-bad" role="alert">
            {error}
          </p>
        )}
        {current && (
          <ul className="mt-2 rounded-lg border border-line" data-testid="routing-table">
            {TIERS.map((tier) => (
              <RoutingRow key={tier.id} tier={tier} entry={current.table[tier.id]} onSave={save} />
            ))}
          </ul>
        )}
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
                key={`${row.tier}-${row.model}-${row.effort}`}
                className="flex items-baseline gap-4 border-b border-line px-4 py-2 last:border-b-0"
              >
                <span className="w-20 shrink-0 text-muted">{row.tier ?? '—'}</span>
                <span className="selectable min-w-0 flex-1">
                  {row.model} · {row.effort ?? '—'}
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
 * two edits made in quick succession are saved together, not one over the other.
 */
function RoutingRow(props: {
  tier: (typeof TIERS)[number];
  entry: { model: string; effort: Effort };
  onSave: (tier: Tier, model: string, effort: Effort) => void;
}) {
  const { tier, entry, onSave } = props;
  const [model, setModel] = useState(entry.model);
  const [effort, setEffort] = useState<Effort>(entry.effort);

  // Follow changes made elsewhere, such as "Reset to defaults".
  useEffect(() => setModel(entry.model), [entry.model]);
  useEffect(() => setEffort(entry.effort), [entry.effort]);

  const commitModel = (): void => {
    const trimmed = model.trim();
    if (!trimmed) setModel(entry.model);
    else if (trimmed !== entry.model) onSave(tier.id, trimmed, effort);
  };

  return (
    <li className="flex items-center gap-3 border-b border-line px-4 py-2.5 last:border-b-0">
      <div className="min-w-0 flex-1">
        <p>{tier.label}</p>
        <p className="text-[11px] text-muted">{tier.example}</p>
      </div>
      <input
        value={model}
        aria-label={`${tier.label} model`}
        spellCheck={false}
        onChange={(event) => setModel(event.target.value)}
        onBlur={commitModel}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
        className="selectable w-40 rounded-md border border-line bg-canvas px-2 py-1 outline-none focus:border-accent"
      />
      <select
        value={effort}
        aria-label={`${tier.label} effort`}
        onChange={(event) => {
          const next = event.target.value as Effort;
          setEffort(next);
          onSave(tier.id, model.trim() || entry.model, next);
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
