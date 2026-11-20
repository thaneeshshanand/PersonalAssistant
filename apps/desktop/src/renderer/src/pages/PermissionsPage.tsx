import { useState } from 'react';
import type { ApprovalRule, Capability, CapabilityState, FolderAccess, FolderMode } from '@assistant/protocol';
import { core } from '../lib/core';
import { errorMessage } from '../lib/format';
import { useGoogle } from '../lib/useGoogle';
import { useList } from '../lib/useList';

const STATES: Array<{ value: CapabilityState; label: string; hint: string }> = [
  { value: 'off', label: 'Off', hint: 'Never allowed. The assistant is not even told this exists.' },
  { value: 'ask', label: 'Ask', hint: 'Asks you every time.' },
  { value: 'auto', label: 'Auto', hint: 'Low-risk actions run; riskier ones still ask.' },
];

const RISK_TONE: Record<Capability['risk'], string> = {
  low: 'text-muted',
  medium: 'text-warn',
  high: 'text-bad',
};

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
    <div className="mx-auto max-w-2xl px-10 py-8">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-lg font-semibold">Permissions</h1>
        <button
          type="button"
          onClick={() => void core.call('agent.setPaused', { paused: !paused }).catch(fail)}
          className={`rounded-md border px-3 py-1.5 font-medium ${
            paused ? 'border-warn text-warn' : 'border-line hover:bg-line/50'
          }`}
        >
          {paused ? 'Resume assistant' : 'Pause assistant'}
        </button>
      </div>
      <p className="mt-2 text-muted">
        The assistant can do only what is switched on here. It cannot change these settings itself.
      </p>
      {paused && (
        <p className="mt-3 rounded-md border border-warn/50 bg-warn/5 px-3 py-2 text-warn" role="status">
          The assistant is paused. Nothing below takes effect until you resume it.
        </p>
      )}
      {(error ?? capabilities.error) && (
        <p className="mt-3 text-bad" role="alert">
          {error ?? capabilities.error}
        </p>
      )}

      {[...groups].map(([group, items]) => (
        <section key={group} className="mt-6" aria-label={group}>
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted">{group}</h2>
          <ul className="mt-2 rounded-lg border border-line">
            {items.map((capability) => (
              <li
                key={capability.id}
                className="flex items-center gap-4 border-b border-line px-4 py-3 last:border-b-0"
                data-testid={`capability-${capability.id}`}
              >
                <div className="min-w-0 flex-1">
                  <p>{capability.label}</p>
                  <p className="mt-0.5 text-[11px] text-muted">{capability.description}</p>
                </div>
                <span className={`w-14 shrink-0 text-[11px] ${RISK_TONE[capability.risk]}`}>
                  {capability.risk} risk
                </span>
                <StateSwitch capability={capability} onChange={(state) => setState(capability, state)} />
              </li>
            ))}
          </ul>
        </section>
      ))}

      <FoldersSection onError={fail} clearError={() => setError(null)} />
      <ConnectedAccountsSection onError={fail} />
      <SavedApprovalsSection onError={fail} />
    </div>
  );
}

/** Accounts outside this computer that the assistant has been given access to. */
function ConnectedAccountsSection({ onError }: { onError: (cause: unknown) => void }) {
  const google = useGoogle();
  const status = google.status;
  return (
    <section className="mt-6" aria-label="Connected accounts">
      <h2 className="text-xs font-medium uppercase tracking-wide text-muted">Connected accounts</h2>
      <div className="mt-2 flex items-center gap-4 rounded-lg border border-line px-4 py-3" data-testid="connected-google">
        <div className="min-w-0 flex-1">
          <p>Google Calendar</p>
          <p className="selectable mt-0.5 text-[11px] text-muted">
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
            className="rounded-md border border-line px-2.5 py-1 hover:bg-line/50"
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
      className="flex shrink-0 overflow-hidden rounded-md border border-line"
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
            onClick={() => !selected && props.onChange(option.value)}
            className={`px-2.5 py-1 text-[12px] ${
              selected ? 'bg-accent font-medium text-white' : 'text-muted hover:bg-line/60 hover:text-ink'
            }`}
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
    <section className="mt-6" aria-label="Folders">
      <h2 className="text-xs font-medium uppercase tracking-wide text-muted">Folders</h2>
      <ul className="mt-2 rounded-lg border border-line" data-testid="folder-list">
        <li className="flex items-center gap-4 border-b border-line px-4 py-3">
          <div className="min-w-0 flex-1">
            <p>Workspace</p>
            <p className="selectable mt-0.5 break-all text-[11px] text-muted">
              {state.workspace ? `${state.workspace.path} · read and change` : 'No workspace folder chosen yet.'}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => run(() => core.call('folders.chooseWorkspace', {}, DIALOG_TIMEOUT))}
            className="shrink-0 rounded-md border border-line px-2.5 py-1 hover:bg-line/50 disabled:opacity-50"
          >
            {state.workspace ? 'Change…' : 'Choose folder…'}
          </button>
        </li>
        {state.grants.map((grant) => (
          <li key={grant.id} className="flex items-center gap-4 border-b border-line px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="selectable break-all">{grant.path}</p>
              <p className="mt-0.5 text-[11px] text-muted">
                {grant.mode === 'read' ? 'read only' : 'read and change'} ·{' '}
                {grant.expiresAt ? `until ${new Date(grant.expiresAt).toLocaleDateString()}` : 'until revoked'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => run(() => core.call('folders.revoke', { id: grant.id }))}
              className="shrink-0 rounded-md border border-line px-2.5 py-1 hover:bg-line/50"
            >
              Revoke
            </button>
          </li>
        ))}
        <li className="flex flex-wrap items-center gap-2 px-4 py-3">
          <span className="text-muted">Share another folder:</span>
          <select
            value={mode}
            onChange={(event) => setMode(event.target.value as FolderMode)}
            aria-label="Access"
            className="rounded-md border border-line bg-canvas px-2 py-1"
          >
            <option value="read">Read only</option>
            <option value="read-write">Read and change</option>
          </select>
          <select
            value={days}
            onChange={(event) => setDays(event.target.value as typeof days)}
            aria-label="Duration"
            className="rounded-md border border-line bg-canvas px-2 py-1"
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
            className="rounded-md border border-line px-2.5 py-1 hover:bg-line/50 disabled:opacity-50"
          >
            Choose folder…
          </button>
        </li>
      </ul>
      <p className="mt-2 text-[11px] text-muted">
        Hidden files, key and password files, your Library and this app's own data stay off limits inside any
        shared folder.
      </p>
    </section>
  );
}

function SavedApprovalsSection(props: { onError: (cause: unknown) => void }) {
  const rules = useList<ApprovalRule>('rules', async () => (await core.call('rules.list', {})).rules);
  return (
    <section className="mt-6" aria-label="Saved approvals">
      <h2 className="text-xs font-medium uppercase tracking-wide text-muted">Saved approvals</h2>
      {rules.items.length === 0 ? (
        <p className="mt-2 text-muted">
          None. When an approval card offers "Always allow", choosing it adds an entry here.
        </p>
      ) : (
        <ul className="mt-2 rounded-lg border border-line" data-testid="rule-list">
          {rules.items.map((rule) => (
            <li key={rule.id} className="flex items-center gap-4 border-b border-line px-4 py-3 last:border-b-0">
              <div className="min-w-0 flex-1">
                <p className="selectable">{rule.label}</p>
                <p className="mt-0.5 text-[11px] text-muted">
                  used {rule.useCount} {rule.useCount === 1 ? 'time' : 'times'} · does not apply after outside
                  content has been read
                </p>
              </div>
              <button
                type="button"
                onClick={() => void core.call('rules.revoke', { id: rule.id }).catch(props.onError)}
                className="shrink-0 rounded-md border border-line px-2.5 py-1 hover:bg-line/50"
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
