import type { ApprovalRule } from '@assistant/protocol';
import { core } from '../lib/core';
import { useList } from '../lib/useList';

export function SavedApprovalsSection(props: { onError: (cause: unknown) => void }) {
  const rules = useList<ApprovalRule>('rules', async () => (await core.call('rules.list', {})).rules);
  return (
    <section className="mt-7" aria-label="Saved approvals">
      <h2 className="section-title">Saved approvals</h2>
      {rules.items.length === 0 ? (
        <p className="mt-2 text-muted">
          None. When an approval card offers "Always allow", choosing it adds an entry here.
        </p>
      ) : (
        <ul className="sheet mt-2" data-testid="rule-list">
          {rules.items.map((rule) => (
            <li key={rule.id} className="row flex items-center gap-4">
              <div className="min-w-0 flex-1">
                <p className="selectable">{rule.label}</p>
                <p className="meta">
                  used {rule.useCount} {rule.useCount === 1 ? 'time' : 'times'} · does not apply after outside
                  content has been read
                </p>
              </div>
              <button
                type="button"
                onClick={() => void core.call('rules.revoke', { id: rule.id }).catch(props.onError)}
                className="btn btn-sm"
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
