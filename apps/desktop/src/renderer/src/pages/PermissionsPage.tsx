import { useState } from 'react';
import type { Capability, CapabilityState } from '@assistant/protocol';
import { core } from '../lib/core';
import { errorMessage } from '../lib/format';
import { useList } from '../lib/useList';
import { ErrorNote } from '../components/ErrorNote';
import { ConnectedAccountsSection } from '../components/ConnectedAccountsSection';
import { FoldersSection } from '../components/FoldersSection';
import { ModelProvidersSection } from '../components/ModelProvidersSection';
import { SavedApprovalsSection } from '../components/SavedApprovalsSection';

const STATES: Array<{ value: CapabilityState; label: string; hint: string }> = [
  { value: 'off', label: 'Off', hint: 'Never allowed. The assistant is not even told this exists.' },
  { value: 'ask', label: 'Ask', hint: 'Asks you every time.' },
  { value: 'auto', label: 'Auto', hint: 'Low-risk actions run; riskier ones still ask.' },
];

/**
 * Where you decide what the assistant may do. Every control here calls a
 * client-only API; the assistant has no tool that can reach any of them.
 */
export function PermissionsPage({ paused }: { paused: boolean }) {
  const capabilities = useList<Capability>(
    'permissions',
    async () => (await core.call('permissions.list', {})).capabilities,
  );
  const [error, setError] = useState<string | null>(null);
  const fail = (cause: unknown): void => setError(errorMessage(cause));

  const groups = new Map<string, Capability[]>();
  for (const capability of capabilities.items) {
    groups.set(capability.group, [...(groups.get(capability.group) ?? []), capability]);
  }

  const setState = (capability: Capability, state: CapabilityState): void => {
    setError(null);
    core.call('permissions.set', { id: capability.id, state }).catch(fail);
  };

  return (
    <div className="page">
      <div className="flex items-start justify-between gap-4">
        <h1 className="page-title">Permissions</h1>
        <button
          type="button"
          onClick={() => void core.call('agent.setPaused', { paused: !paused }).catch(fail)}
          className={`btn ${paused ? 'btn-primary' : ''}`}
        >
          {paused ? 'Resume assistant' : 'Pause assistant'}
        </button>
      </div>
      <p className="mt-3 text-muted">
        The assistant can do only what is switched on here. It cannot change these settings itself.
      </p>
      {paused && (
        <p className="callout mt-4" role="status">
          The assistant is paused. Nothing below takes effect until you resume it.
        </p>
      )}
      <ErrorNote error={error ?? capabilities.error} className="mt-3" />

      {[...groups].map(([group, items]) => (
        <section key={group} className="mt-7" aria-label={group}>
          <h2 className="section-title">{group}</h2>
          <ul className="sheet mt-2">
            {items.map((capability) => (
              <li
                key={capability.id}
                className="row flex items-center gap-4"
                data-testid={`capability-${capability.id}`}
              >
                <div className="min-w-0 flex-1">
                  <p>{capability.label}</p>
                  <p className="meta">{capability.description}</p>
                </div>
                <span className="tag shrink-0" data-tone={capability.risk}>
                  {capability.risk} risk
                </span>
                <StateSwitch capability={capability} onChange={(state) => setState(capability, state)} />
              </li>
            ))}
          </ul>
        </section>
      ))}

      <FoldersSection onError={fail} clearError={() => setError(null)} />
      <ModelProvidersSection onError={fail} clearError={() => setError(null)} />
      <ConnectedAccountsSection onError={fail} />
      <SavedApprovalsSection onError={fail} />
    </div>
  );
}

function StateSwitch(props: { capability: Capability; onChange: (state: CapabilityState) => void }) {
  return (
    <div
      role="radiogroup"
      aria-label={`${props.capability.label}: permission`}
      className="seg"
    >
      {STATES.map((option) => {
        const selected = props.capability.state === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            title={option.hint}
            data-off={option.value === 'off' ? '' : undefined}
            onClick={() => !selected && props.onChange(option.value)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
