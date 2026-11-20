import { useState } from 'react';
import type {
  ApprovalRule,
  Capability,
  CapabilityState,
  FolderAccess,
  FolderMode,
  ProviderInfo,
} from '@assistant/protocol';
import { Icon } from '../components/Sketch';
import { core } from '../lib/core';
import { errorMessage } from '../lib/format';
import { useGoogle } from '../lib/useGoogle';
import { useList } from '../lib/useList';
import { useProviders } from '../lib/useProviders';

const STATES: Array<{ value: CapabilityState; label: string; hint: string }> = [
  { value: 'off', label: 'Off', hint: 'Never allowed. The assistant is not even told this exists.' },
  { value: 'ask', label: 'Ask', hint: 'Asks you every time.' },
  { value: 'auto', label: 'Auto', hint: 'Low-risk actions run; riskier ones still ask.' },
];

// A long wait: these calls return only when you close the system folder dialog.
const DIALOG_TIMEOUT = { timeoutMs: 10 * 60_000 };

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
      {(error ?? capabilities.error) && (
        <p className="mt-3 text-bad" role="alert">
          {error ?? capabilities.error}
        </p>
      )}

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

/**
 * Which companies' models may answer, in what order, and what each may be
 * sent. Everything typed into a chat goes to the provider that answers it, so
 * each one is a switch here.
 */
function ModelProvidersSection(props: { onError: (cause: unknown) => void; clearError: () => void }) {
  const { providers, checkElsewhere, error } = useProviders();
  const run = (action: () => Promise<unknown>): void => {
    props.clearError();
    action().catch(props.onError);
  };
  const describe = (provider: ProviderInfo): string => {
    if (provider.kind === 'subscription') return 'Your Claude subscription, signed in on this Mac.';
    if (provider.kind === 'test') return 'A scripted stand-in for a model, used for testing.';
    if (!provider.hasKey) return 'No key saved. Add one in Settings to use it.';
    return provider.problem ?? 'Reached with the API key saved in Settings.';
  };

  return (
    <section className="mt-7" aria-label="Model providers">
      <h2 className="section-title">Model providers</h2>
      {error && (
        <p className="mt-2 text-bad" role="alert">
          {error}
        </p>
      )}
      <ul className="sheet mt-2" data-testid="provider-list">
        {providers.map((provider, index) => {
          const usable = provider.kind !== 'api-key' || provider.hasKey;
          return (
            <li
              key={provider.id}
              className="row flex items-center gap-3"
              data-testid={`provider-${provider.id}`}
            >
              <div className="flex shrink-0 flex-col">
                <button
                  type="button"
                  aria-label={`Try ${provider.label} earlier`}
                  disabled={index === 0}
                  onClick={() => run(() => core.call('providers.move', { id: provider.id, direction: 'up' }))}
                  className="btn-icon"
                >
                  <Icon name="up" className="icon-sm icon-bold" />
                </button>
                <button
                  type="button"
                  aria-label={`Try ${provider.label} later`}
                  disabled={index === providers.length - 1}
                  onClick={() => run(() => core.call('providers.move', { id: provider.id, direction: 'down' }))}
                  className="btn-icon"
                >
                  <Icon name="down" className="icon-sm icon-bold" />
                </button>
              </div>
              <div className="min-w-0 flex-1">
                <p>{provider.label}</p>
                <p className="meta">{describe(provider)}</p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1.5">
                <TwoWaySwitch
                  label={`${provider.label}: in use`}
                  options={['Off', 'On']}
                  value={provider.enabled}
                  disabled={!usable}
                  onChange={(enabled) => run(() => core.call('providers.update', { id: provider.id, enabled }))}
                />
                <div className="flex items-center gap-2">
                  <span className="meta">Calendar and files</span>
                  <TwoWaySwitch
                    label={`${provider.label}: calendar and file content`}
                    options={['No', 'Yes']}
                    value={provider.privateContent}
                    disabled={!usable}
                    onChange={(privateContent) =>
                      run(() => core.call('providers.update', { id: provider.id, privateContent }))
                    }
                  />
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      <label className="mt-4 flex items-start gap-3">
        <input
          type="checkbox"
          className="mt-px"
          checked={checkElsewhere}
          onChange={(event) =>
            run(() => core.call('providers.setCheckElsewhere', { enabled: event.target.checked }))
          }
        />
        <span>
          Have a different provider double-check risky actions
          <span className="meta block">
            When more than one provider is in use, the independent check on a risky action is made by a model from
            a different company than the one proposing it. It is sent your request and a description of the action.
          </span>
        </span>
      </label>
      <p className="meta mt-3">
        Providers are tried from the top; the next one takes over if one cannot answer. Whatever you type goes to
        the provider that answers. A provider set to No is never sent what the assistant reads from your calendar
        or files: such a request is passed to the next provider that is allowed, or declined.
      </p>
    </section>
  );
}

function TwoWaySwitch(props: {
  label: string;
  options: [off: string, on: string];
  value: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={props.label}
      className={`seg ${props.disabled ? 'opacity-40' : ''}`}
    >
      {[false, true].map((value) => {
        const selected = props.value === value;
        return (
          <button
            key={String(value)}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={props.disabled}
            data-off={value ? undefined : ''}
            onClick={() => !selected && props.onChange(value)}
          >
            {props.options[value ? 1 : 0]}
          </button>
        );
      })}
    </div>
  );
}

/** Accounts outside this computer that the assistant has been given access to. */
function ConnectedAccountsSection({ onError }: { onError: (cause: unknown) => void }) {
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
                : 'Not connected. Connect it on the Calendar screen.'}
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

function FoldersSection(props: { onError: (cause: unknown) => void; clearError: () => void }) {
  const folders = useList<{ workspace: FolderAccess | null; grants: FolderAccess[] }>('folders', async () => [
    await core.call('folders.list', {}),
  ]);
  const [mode, setMode] = useState<FolderMode>('read');
  const [days, setDays] = useState<'7' | '30' | 'never'>('7');
  const [busy, setBusy] = useState(false);
  const state = folders.items[0] ?? { workspace: null, grants: [] };

  // The path is never typed or sent from here: each action opens the system
  // folder dialog, and the core takes the path from that.
  const run = (action: () => Promise<unknown>): void => {
    props.clearError();
    setBusy(true);
    action()
      .catch(props.onError)
      .finally(() => setBusy(false));
  };

  return (
    <section className="mt-7" aria-label="Folders">
      <h2 className="section-title">Folders</h2>
      <ul className="sheet mt-2" data-testid="folder-list">
        <li className="row flex items-center gap-4">
          <div className="min-w-0 flex-1">
            <p>Workspace</p>
            <p className="meta selectable break-all">
              {state.workspace ? `${state.workspace.path} · read and change` : 'No workspace folder chosen yet.'}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => run(() => core.call('folders.chooseWorkspace', {}, DIALOG_TIMEOUT))}
            className="btn btn-sm"
          >
            {state.workspace ? 'Change…' : 'Choose folder…'}
          </button>
        </li>
        {state.grants.map((grant) => (
          <li key={grant.id} className="row flex items-center gap-4">
            <div className="min-w-0 flex-1">
              <p className="selectable break-all">{grant.path}</p>
              <p className="meta">
                {grant.mode === 'read' ? 'read only' : 'read and change'} ·{' '}
                {grant.expiresAt ? `until ${new Date(grant.expiresAt).toLocaleDateString()}` : 'until revoked'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => run(() => core.call('folders.revoke', { id: grant.id }))}
              className="btn btn-sm"
            >
              Revoke
            </button>
          </li>
        ))}
        <li className="row flex flex-wrap items-center gap-2.5">
          <span className="text-muted">Share another folder:</span>
          <select
            value={mode}
            onChange={(event) => setMode(event.target.value as FolderMode)}
            aria-label="Access"
            className="field field-sm"
          >
            <option value="read">Read only</option>
            <option value="read-write">Read and change</option>
          </select>
          <select
            value={days}
            onChange={(event) => setDays(event.target.value as typeof days)}
            aria-label="Duration"
            className="field field-sm"
          >
            <option value="7">for 7 days</option>
            <option value="30">for 30 days</option>
            <option value="never">until revoked</option>
          </select>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              run(() =>
                core.call(
                  'folders.grant',
                  { mode, expiresInDays: days === 'never' ? null : Number(days) },
                  DIALOG_TIMEOUT,
                ),
              )
            }
            className="btn btn-sm"
          >
            Choose folder…
          </button>
        </li>
      </ul>
      <p className="meta mt-3">
        Hidden files, key and password files, your Library and this app's own data stay off limits inside any
        shared folder.
      </p>
    </section>
  );
}

function SavedApprovalsSection(props: { onError: (cause: unknown) => void }) {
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
