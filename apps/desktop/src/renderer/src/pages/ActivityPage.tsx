import { useState } from 'react';
import type { ActivityEntry } from '@assistant/protocol';
import { core } from '../lib/core';
import { engineLabel, errorMessage, formatTime, riskLabel } from '../lib/format';
import { useList } from '../lib/useList';
import { PageFrame } from './PageFrame';

/** One line in the activity view: either a tool call (several log entries) or a single event. */
interface Row {
  key: string;
  /** Position in the log, used for ordering. */
  seq: number;
  at: string;
  title: string;
  badge: { text: 'Allowed' | 'Approved' | 'Blocked' | 'Queued' | 'Rejected' | 'Failed' | 'You' | 'Ran'; tone: string };
  detail: string | null;
  meta: string | null;
}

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
          className="rounded-md border border-line px-2.5 py-1 hover:bg-line/50"
        >
          Verify log
        </button>
      }
    >
      {verification && <VerificationNote result={verification} />}
      <ul className="rounded-lg border border-line" data-testid="activity-list">
        {rows.map((row) => (
          <li key={row.key} className="border-b border-line px-4 py-2.5 last:border-b-0">
            <div className="flex items-baseline gap-3">
              <span className={`w-16 shrink-0 text-[11px] font-medium ${row.badge.tone}`}>{row.badge.text}</span>
              <span className="selectable min-w-0 flex-1">{row.title}</span>
              <span className="shrink-0 text-[11px] text-muted">{formatTime(row.at)}</span>
            </div>
            {(row.detail || row.meta) && (
              <p className="selectable mt-0.5 pl-19 text-[11px] text-muted">
                {[row.detail, row.meta].filter(Boolean).join(' · ')}
              </p>
            )}
          </li>
        ))}
      </ul>
    </PageFrame>
  );
}

function VerificationNote({ result }: { result: Verification }) {
  if ('failed' in result) return <p className="mb-3 text-bad">Could not verify: {result.failed}</p>;
  return (
    <p className={`mb-3 ${result.ok ? 'text-ok' : 'text-bad'}`} data-testid="verification" role="status">
      {result.ok
        ? `Log is intact: ${result.checked} entries checked.`
        : result.brokenAtSeq !== null
          ? `Log has been altered at entry ${result.brokenAtSeq}.`
          : `Entries are missing from the end of the log: it went further than entry ${result.missingAfterSeq}.`}
    </p>
  );
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []);

/** Folds the decision, approval and outcome entries of one tool call into a single row. */
function toRows(entries: ActivityEntry[]): Row[] {
  const rows: Row[] = [];
  const calls = new Map<string, ActivityEntry[]>();

  // Entries arrive newest first; walk oldest first so each call's story is in order.
  for (const entry of [...entries].reverse()) {
    if (entry.callId && entry.kind !== 'tool.rejected' && entry.kind !== 'rule.created') {
      const group = calls.get(entry.callId) ?? [];
      if (group.length === 0) calls.set(entry.callId, group);
      group.push(entry);
    } else {
      rows.push(standaloneRow(entry));
    }
  }

  for (const [callId, group] of calls) {
    const decision = group.find((entry) => entry.kind === 'tool.decision');
    const approval = group.find((entry) => entry.kind === 'approval');
    const outcome = group.find((entry) => entry.kind === 'tool.outcome');
    if (!decision) continue;

    const result = text(outcome?.data['outcome']);
    const badge: Row['badge'] =
      result === 'executed'
        ? approval
          ? { text: 'Approved', tone: 'text-ok' }
          : { text: 'Allowed', tone: 'text-ok' }
        : result === 'failed'
          ? { text: 'Failed', tone: 'text-warn' }
          : result === 'queued'
            ? { text: 'Queued', tone: 'text-warn' }
            : { text: 'Blocked', tone: 'text-bad' };
    const reasons = list(decision.data['reasons']);
    const why = text(outcome?.data['detail']) || reasons.join(' ');
    const risk = typeof decision.data['risk'] === 'number' ? decision.data['risk'] : 0;

    rows.push({
      key: callId,
      seq: decision.seq,
      at: decision.at,
      title: text(decision.data['title']) || text(decision.data['tool']),
      badge,
      detail: why || null,
      meta:
        decision.data['mode'] === 'inbox'
          ? `${riskLabel(risk)} · approved from the inbox`
          : `${riskLabel(risk)} · ${engineLabel(text(decision.data['engine']))} ${text(decision.data['model'])}`,
    });
  }

  return rows.sort((a, b) => b.seq - a.seq);
}

function standaloneRow(entry: ActivityEntry): Row {
  const base = { key: `seq-${entry.seq}`, seq: entry.seq, at: entry.at, meta: null };
  switch (entry.kind) {
    case 'tool.rejected':
      return {
        ...base,
        title: `Tried to use "${text(entry.data['tool'])}"`,
        badge: { text: 'Rejected', tone: 'text-bad' },
        detail: text(entry.data['reason']) || null,
      };
    case 'task.run':
      return {
        ...base,
        title: `Scheduled task "${text(entry.data['task'])}" ran`,
        badge: { text: 'Ran', tone: 'text-muted' },
        detail:
          text(entry.data['status']) === 'complete'
            ? entry.data['queued']
              ? `${String(entry.data['queued'])} waiting for approval`
              : null
            : 'Did not finish',
      };
    case 'task.saved':
      return { ...base, title: `Scheduled task "${text(entry.data['task'])}" saved`, badge: { text: 'You', tone: 'text-muted' }, detail: entry.data['enabled'] === false ? 'switched off' : null };
    case 'task.deleted':
      return { ...base, title: `Scheduled task "${text(entry.data['task'])}" deleted`, badge: { text: 'You', tone: 'text-muted' }, detail: null };
    case 'inbox.denied':
      return { ...base, title: 'Declined a queued action', badge: { text: 'You', tone: 'text-muted' }, detail: `from "${text(entry.data['task'])}"` };
    case 'user.memory':
      return { ...base, title: `Memory: ${text(entry.data['action'])}`, badge: { text: 'You', tone: 'text-muted' }, detail: null };
    case 'user.reminder':
      return { ...base, title: `Reminder "${text(entry.data['message'])}" ${text(entry.data['action'])}`, badge: { text: 'You', tone: 'text-muted' }, detail: null };
    case 'background.changed':
      return { ...base, title: `Birthday notices switched ${entry.data['birthdayNotices'] === false ? 'off' : 'on'}`, badge: { text: 'You', tone: 'text-muted' }, detail: null };
    case 'route.escalated':
      return {
        ...base,
        title: `Moved a request up from ${text(entry.data['from'])} to ${text(entry.data['to'])}`,
        badge: { text: 'Allowed', tone: 'text-muted' },
        detail: text(entry.data['reason']) || null,
      };
    case 'route.handover':
      return {
        ...base,
        title: `Passed a request from ${text(entry.data['from'])} to ${text(entry.data['to'])}`,
        badge: { text: 'Allowed', tone: 'text-muted' },
        detail: text(entry.data['reason']) || null,
      };
    case 'route.failover':
      return {
        ...base,
        title: `${text(entry.data['from'])} could not answer; ${text(entry.data['to'])} took over`,
        badge: { text: 'Allowed', tone: 'text-warn' },
        detail: text(entry.data['reason']) || null,
      };
    case 'routing.changed':
      return {
        ...base,
        title: `Model for "${text(entry.data['tier'])}" requests changed`,
        badge: { text: 'You', tone: 'text-muted' },
        detail: [text(entry.data['provider']), text(entry.data['model']), text(entry.data['effort'])].filter(Boolean).join(' · '),
      };
    case 'routing.reset':
      return {
        ...base,
        title: 'Model routing reset to defaults',
        badge: { text: 'You', tone: 'text-muted' },
        detail: text(entry.data['provider']) || null,
      };
    case 'provider.key':
      return {
        ...base,
        title: `${text(entry.data['provider'])} key ${text(entry.data['action']) === 'removed' ? 'removed' : 'saved'}`,
        badge: { text: 'You', tone: 'text-muted' },
        detail: null,
      };
    case 'provider.changed': {
      const changes = [
        entry.data['enabled'] === undefined ? '' : entry.data['enabled'] ? 'switched on' : 'switched off',
        entry.data['privateContent'] === undefined
          ? ''
          : entry.data['privateContent']
            ? 'may now see calendar and file content'
            : 'may no longer see calendar and file content',
      ].filter(Boolean);
      return {
        ...base,
        title: `Model provider ${text(entry.data['provider'])} changed`,
        badge: { text: 'You', tone: 'text-muted' },
        detail: changes.join(' · ') || null,
      };
    }
    case 'provider.order':
      return {
        ...base,
        title: 'Order of model providers changed',
        badge: { text: 'You', tone: 'text-muted' },
        detail: list(entry.data['order']).join(', '),
      };
    case 'provider.check':
      return {
        ...base,
        title: `Independent check: ${entry.data['elsewhere'] ? 'a different provider when possible' : 'the same provider'}`,
        badge: { text: 'You', tone: 'text-muted' },
        detail: null,
      };
    case 'folder.workspace':
      return { ...base, title: 'Workspace folder chosen', badge: { text: 'You', tone: 'text-muted' }, detail: text(entry.data['path']) };
    case 'folder.granted':
      return {
        ...base,
        title: 'Folder shared',
        badge: { text: 'You', tone: 'text-muted' },
        detail: `${text(entry.data['path'])} · ${text(entry.data['mode']) === 'read' ? 'read only' : 'read and change'}`,
      };
    case 'folder.revoked':
      return { ...base, title: 'Folder sharing revoked', badge: { text: 'You', tone: 'text-muted' }, detail: text(entry.data['path']) };
    case 'rule.created':
      return { ...base, title: 'Saved an approval', badge: { text: 'You', tone: 'text-muted' }, detail: text(entry.data['label']) };
    case 'rule.revoked':
      return { ...base, title: 'Revoked a saved approval', badge: { text: 'You', tone: 'text-muted' }, detail: text(entry.data['label']) };
    case 'permission.changed':
      return {
        ...base,
        title: `Permission "${text(entry.data['label']) || text(entry.data['capability'])}" changed`,
        badge: { text: 'You', tone: 'text-muted' },
        detail: `${text(entry.data['from'])} → ${text(entry.data['to'])}`,
      };
    case 'audit.truncated':
      return {
        ...base,
        title: 'Entries were missing from the end of this log',
        badge: { text: 'Blocked', tone: 'text-bad' },
        detail: `It had reached entry ${String(entry.data['knownSeq'])} but ended at ${String(entry.data['foundSeq'])}`,
      };
    case 'google.connected':
      return {
        ...base,
        title: 'Google Calendar connected',
        badge: { text: 'You', tone: 'text-muted' },
        detail: `${text(entry.data['account'])}${text(entry.data['access']) === 'read' ? ' · reading only' : ' · reading and changing'}`,
      };
    case 'google.disconnected':
      return {
        ...base,
        title: 'Google Calendar disconnected',
        badge: { text: 'You', tone: 'text-muted' },
        detail: entry.data['withdrawn'] === false ? 'Google could not be told' : 'access withdrawn at Google',
      };
    case 'birthdays.imported':
      return {
        ...base,
        title: 'Birthdays imported from Google Calendar',
        badge: { text: 'You', tone: 'text-muted' },
        detail: `${String(entry.data['added'])} added`,
      };
    case 'claude.auth':
      return {
        ...base,
        title: text(entry.data['mode']) === 'token' ? 'Claude token saved' : 'Claude token removed',
        badge: { text: 'You', tone: 'text-muted' },
        detail: null,
      };
    case 'agent.paused':
      return { ...base, title: 'Assistant paused', badge: { text: 'You', tone: 'text-muted' }, detail: null };
    case 'agent.resumed':
      return { ...base, title: 'Assistant resumed', badge: { text: 'You', tone: 'text-muted' }, detail: null };
    case 'user.todo':
      return {
        ...base,
        title: `Todo "${text(entry.data['title'])}" ${text(entry.data['action'])}`,
        badge: { text: 'You', tone: 'text-muted' },
        detail: null,
      };
    default:
      return { ...base, title: entry.kind, badge: { text: 'You', tone: 'text-muted' }, detail: null };
  }
}
