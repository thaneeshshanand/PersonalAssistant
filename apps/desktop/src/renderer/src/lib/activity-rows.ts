import type { ActivityEntry } from '@assistant/protocol';
import { engineLabel, riskLabel } from './format';

/**
 * What the Activity screen says about each entry of the log. Kept apart from
 * the screen so that it can be tested as plain text in, plain text out.
 */

/** One line in the activity view: either a tool call (several log entries) or a single event. */
export interface Row {
  key: string;
  /** Position in the log, used for ordering. */
  seq: number;
  at: string;
  title: string;
  /** The tone is the colour of the tag: green for done, amber for held up, red for refused, plain for the rest. */
  badge: {
    text: 'Allowed' | 'Approved' | 'Blocked' | 'Queued' | 'Rejected' | 'Failed' | 'You' | 'Ran';
    tone: 'ok' | 'medium' | 'high' | 'low';
  };
  detail: string | null;
  meta: string | null;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []);

/** Folds the decision, approval and outcome entries of one tool call into a single row. */
export function toRows(entries: ActivityEntry[]): Row[] {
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
          ? { text: 'Approved', tone: 'ok' }
          : { text: 'Allowed', tone: 'ok' }
        : result === 'failed'
          ? { text: 'Failed', tone: 'medium' }
          : result === 'queued'
            ? { text: 'Queued', tone: 'medium' }
            : { text: 'Blocked', tone: 'high' };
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

type Data = ActivityEntry['data'];
/** What is said about one entry. The tag is "You" unless given: most entries record something the user did. */
interface Said {
  title: string;
  detail?: string | null;
  badge?: Row['badge'];
}

const YOU: Row['badge'] = { text: 'You', tone: 'low' };

/**
 * What each kind of entry says. A new kind of log entry gets a line here; one
 * that has none is shown by its kind alone.
 */
const SAYS = new Map<string, (data: Data) => Said>([
  [
    'tool.rejected',
    (data) => ({
      title: `Tried to use "${text(data['tool'])}"`,
      badge: { text: 'Rejected', tone: 'high' },
      detail: text(data['reason']) || null,
    }),
  ],
  [
    'task.run',
    (data) => ({
      title: `Scheduled task "${text(data['task'])}" ran`,
      badge: { text: 'Ran', tone: 'low' },
      detail:
        text(data['status']) === 'complete'
          ? data['queued']
            ? `${String(data['queued'])} waiting for approval`
            : null
          : 'Did not finish',
    }),
  ],
  [
    'task.saved',
    (data) => ({
      title: `Scheduled task "${text(data['task'])}" saved`,
      detail: data['enabled'] === false ? 'switched off' : null,
    }),
  ],
  ['task.deleted', (data) => ({ title: `Scheduled task "${text(data['task'])}" deleted` })],
  ['inbox.denied', (data) => ({ title: 'Declined a queued action', detail: `from "${text(data['task'])}"` })],
  ['user.memory', (data) => ({ title: `Memory: ${text(data['action'])}` })],
  ['user.reminder', (data) => ({ title: `Reminder "${text(data['message'])}" ${text(data['action'])}` })],
  [
    'user.note',
    (data) =>
      // Dictation is logged for each stretch of speech: that it happened, never what was said.
      data['action'] === 'dictated'
        ? { title: `Dictated into note "${text(data['title'])}"` }
        : { title: `Note "${text(data['title'])}" ${text(data['action'])}` },
  ],
  ['user.birthday', (data) => ({ title: `Birthday for "${text(data['name'])}" ${text(data['action'])}` })],
  ['user.todo', (data) => ({ title: `Todo "${text(data['title'])}" ${text(data['action'])}` })],
  [
    'background.changed',
    (data) => ({ title: `Birthday notices switched ${data['birthdayNotices'] === false ? 'off' : 'on'}` }),
  ],
  [
    'route.escalated',
    (data) => ({
      title: `Moved a request up from ${text(data['from'])} to ${text(data['to'])}`,
      badge: { text: 'Allowed', tone: 'low' },
      detail: text(data['reason']) || null,
    }),
  ],
  [
    'route.handover',
    (data) => ({
      title: `Passed a request from ${text(data['from'])} to ${text(data['to'])}`,
      badge: { text: 'Allowed', tone: 'low' },
      detail: text(data['reason']) || null,
    }),
  ],
  [
    'route.failover',
    (data) => ({
      title: `${text(data['from'])} could not answer; ${text(data['to'])} took over`,
      badge: { text: 'Allowed', tone: 'medium' },
      detail: text(data['reason']) || null,
    }),
  ],
  [
    'routing.changed',
    (data) => ({
      title: `Model for "${text(data['tier'])}" requests changed`,
      detail: [text(data['provider']), text(data['model']), text(data['effort'])].filter(Boolean).join(' · '),
    }),
  ],
  ['routing.reset', (data) => ({ title: 'Model routing reset to defaults', detail: text(data['provider']) || null })],
  [
    'provider.key',
    (data) => ({ title: `${text(data['provider'])} key ${text(data['action']) === 'removed' ? 'removed' : 'saved'}` }),
  ],
  [
    'provider.changed',
    (data) => {
      const changes = [
        data['enabled'] === undefined ? '' : data['enabled'] ? 'switched on' : 'switched off',
        data['privateContent'] === undefined
          ? ''
          : data['privateContent']
            ? 'may now see calendar and file content'
            : 'may no longer see calendar and file content',
      ].filter(Boolean);
      return { title: `Model provider ${text(data['provider'])} changed`, detail: changes.join(' · ') || null };
    },
  ],
  ['provider.order', (data) => ({ title: 'Order of model providers changed', detail: list(data['order']).join(', ') })],
  [
    'provider.check',
    (data) => ({
      title: `Independent check: ${data['elsewhere'] ? 'a different provider when possible' : 'the same provider'}`,
    }),
  ],
  ['folder.workspace', (data) => ({ title: 'Workspace folder chosen', detail: text(data['path']) })],
  [
    'folder.granted',
    (data) => ({
      title: 'Folder shared',
      detail: `${text(data['path'])} · ${text(data['mode']) === 'read' ? 'read only' : 'read and change'}`,
    }),
  ],
  ['folder.revoked', (data) => ({ title: 'Folder sharing revoked', detail: text(data['path']) })],
  ['rule.created', (data) => ({ title: 'Saved an approval', detail: text(data['label']) })],
  ['rule.revoked', (data) => ({ title: 'Revoked a saved approval', detail: text(data['label']) })],
  [
    'permission.changed',
    (data) => ({
      title: `Permission "${text(data['label']) || text(data['capability'])}" changed`,
      detail: `${text(data['from'])} → ${text(data['to'])}`,
    }),
  ],
  [
    'audit.truncated',
    (data) => ({
      title: 'Entries were missing from the end of this log',
      badge: { text: 'Blocked', tone: 'high' },
      detail: `It had reached entry ${String(data['knownSeq'])} but ended at ${String(data['foundSeq'])}`,
    }),
  ],
  [
    'google.connected',
    (data) => ({
      title: 'Google Calendar connected',
      detail: `${text(data['account'])}${text(data['access']) === 'read' ? ' · reading only' : ' · reading and changing'}`,
    }),
  ],
  [
    'google.disconnected',
    (data) => ({
      title: 'Google Calendar disconnected',
      detail: data['withdrawn'] === false ? 'Google could not be told' : 'access withdrawn at Google',
    }),
  ],
  [
    'birthdays.imported',
    (data) => ({ title: 'Birthdays imported from Google Calendar', detail: `${String(data['added'])} added` }),
  ],
  ['claude.auth', (data) => ({ title: text(data['mode']) === 'token' ? 'Claude token saved' : 'Claude token removed' })],
  [
    'voice.approval',
    (data) => ({ title: data['on'] === true ? 'Approve by voice switched on' : 'Approve by voice switched off' }),
  ],
  ['agent.paused', () => ({ title: 'Assistant paused' })],
  ['agent.resumed', () => ({ title: 'Assistant resumed' })],
]);

function standaloneRow(entry: ActivityEntry): Row {
  const said: Said = SAYS.get(entry.kind)?.(entry.data) ?? { title: entry.kind };
  return {
    key: `seq-${entry.seq}`,
    seq: entry.seq,
    at: entry.at,
    meta: null,
    title: said.title,
    badge: said.badge ?? YOU,
    detail: said.detail ?? null,
  };
}
