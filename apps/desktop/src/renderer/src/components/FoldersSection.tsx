import { useState } from 'react';
import type { FolderAccess, FolderMode } from '@assistant/protocol';
import { core } from '../lib/core';
import { useList } from '../lib/useList';

// A long wait: these calls return only when you close the system folder dialog.
const DIALOG_TIMEOUT = { timeoutMs: 10 * 60_000 };

export function FoldersSection(props: { onError: (cause: unknown) => void; clearError: () => void }) {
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
