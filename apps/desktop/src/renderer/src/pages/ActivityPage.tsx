import { useState } from 'react';
import type { ActivityEntry } from '@assistant/protocol';
import { core } from '../lib/core';
import { toRows } from '../lib/activity-rows';
import { errorMessage, formatTime } from '../lib/format';
import { useList } from '../lib/useList';
import { PageFrame } from './PageFrame';

type Verification =
  | { ok: boolean; checked: number; brokenAtSeq: number | null; missingAfterSeq: number | null }
  | { failed: string };

export function ActivityPage() {
  const list = useList<ActivityEntry>(
    'activity',
    async () => (await core.call('activity.list', { limit: 200 })).entries,
  );
  const [verification, setVerification] = useState<Verification | null>(null);

  const verify = (): void => {
    core
      .call('activity.verify', {})
      .then(setVerification)
      .catch((cause: unknown) => setVerification({ failed: errorMessage(cause) }));
  };

  const rows = toRows(list.items);

  return (
    <PageFrame
      title="Activity"
      loading={list.loading}
      error={list.error}
      empty={rows.length === 0 ? 'Nothing has happened yet.' : null}
      actions={
        <button
          type="button"
          onClick={verify}
          className="btn"
        >
          Verify log
        </button>
      }
    >
      {verification && <VerificationNote result={verification} />}
      <ul className="sheet" data-testid="activity-list">
        {rows.map((row) => (
          <li key={row.key} className="row flex items-start gap-3.5">
            <span className="flex w-24 shrink-0">
              <span className="tag" data-tone={row.badge.tone}>
                {row.badge.text}
              </span>
            </span>
            <div className="min-w-0 flex-1">
              <p className="selectable">{row.title}</p>
              {(row.detail || row.meta) && (
                <p className="meta selectable">{[row.detail, row.meta].filter(Boolean).join(' · ')}</p>
              )}
            </div>
            <span className="meta mono shrink-0 pt-0.5">{formatTime(row.at)}</span>
          </li>
        ))}
      </ul>
    </PageFrame>
  );
}

function VerificationNote({ result }: { result: Verification }) {
  if ('failed' in result) return <p className="mb-4 text-bad">Could not verify: {result.failed}</p>;
  return (
    <p className={`mb-4 ${result.ok ? 'text-ok' : 'text-bad'}`} data-testid="verification" role="status">
      {result.ok
        ? `Log is intact: ${result.checked} entries checked.`
        : result.brokenAtSeq !== null
          ? `Log has been altered at entry ${result.brokenAtSeq}.`
          : `Entries are missing from the end of the log: it went further than entry ${result.missingAfterSeq}.`}
    </p>
  );
}
