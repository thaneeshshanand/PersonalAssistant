import { describe, expect, it } from 'vitest';
import type { ActivityEntry } from '@assistant/protocol';
import { toRows } from '../../src/renderer/src/lib/activity-rows';

let seq = 0;
function entry(kind: string, data: Record<string, unknown>, callId: string | null = null): ActivityEntry {
  seq += 1;
  return { seq, at: '2026-11-30T09:00:00.000Z', kind, actor: 'user', callId, conversationId: null, turnId: null, data };
}

/** The log is listed newest first, which is how the screen is given it. */
const newestFirst = (...entries: ActivityEntry[]): ActivityEntry[] => [...entries].reverse();

describe('what the Activity screen says about an entry that stands alone', () => {
  it.each<[string, Record<string, unknown>, string, string, string, string | null]>([
    ["tool.rejected", {"tool":"files_delete","reason":"Unknown tool"}, "Tried to use \"files_delete\"", "Rejected", "high", "Unknown tool"],
    ["tool.rejected", {"tool":"files_delete"}, "Tried to use \"files_delete\"", "Rejected", "high", null],
    ["task.run", {"task":"Daily briefing","status":"complete","queued":0}, "Scheduled task \"Daily briefing\" ran", "Ran", "low", null],
    ["task.run", {"task":"Daily briefing","status":"complete","queued":2}, "Scheduled task \"Daily briefing\" ran", "Ran", "low", "2 waiting for approval"],
    ["task.run", {"task":"Daily briefing","status":"error","queued":1}, "Scheduled task \"Daily briefing\" ran", "Ran", "low", "Did not finish"],
    ["task.saved", {"task":"Tidy up","enabled":true}, "Scheduled task \"Tidy up\" saved", "You", "low", null],
    ["task.saved", {"task":"Tidy up","enabled":false}, "Scheduled task \"Tidy up\" saved", "You", "low", "switched off"],
    ["task.deleted", {"task":"Tidy up"}, "Scheduled task \"Tidy up\" deleted", "You", "low", null],
    ["inbox.denied", {"task":"Tidy up"}, "Declined a queued action", "You", "low", "from \"Tidy up\""],
    ["user.memory", {"action":"erased"}, "Memory: erased", "You", "low", null],
    ["user.reminder", {"message":"Call Ada","action":"added"}, "Reminder \"Call Ada\" added", "You", "low", null],
    ["user.note", {"title":"Ideas","action":"dictated"}, "Dictated into note \"Ideas\"", "You", "low", null],
    ["user.note", {"title":"Ideas","action":"saved"}, "Note \"Ideas\" saved", "You", "low", null],
    ["user.birthday", {"name":"Ada","action":"removed"}, "Birthday for \"Ada\" removed", "You", "low", null],
    ["background.changed", {"birthdayNotices":false}, "Birthday notices switched off", "You", "low", null],
    ["background.changed", {"birthdayNotices":true}, "Birthday notices switched on", "You", "low", null],
    ["route.escalated", {"from":"Claude · fast","to":"Claude · deep","reason":"Asked for more."}, "Moved a request up from Claude · fast to Claude · deep", "Allowed", "low", "Asked for more."],
    ["route.escalated", {"from":"Claude · fast","to":"Claude · deep"}, "Moved a request up from Claude · fast to Claude · deep", "Allowed", "low", null],
    ["route.handover", {"from":"OpenAI · standard","to":"Claude · standard","reason":"May not see files."}, "Passed a request from OpenAI · standard to Claude · standard", "Allowed", "low", "May not see files."],
    ["route.failover", {"from":"OpenAI","to":"Claude","reason":"Timed out."}, "OpenAI could not answer; Claude took over", "Allowed", "medium", "Timed out."],
    ["routing.changed", {"tier":"deep","provider":"claude","model":"claude-opus-5-5","effort":"high"}, "Model for \"deep\" requests changed", "You", "low", "claude · claude-opus-5-5 · high"],
    ["routing.changed", {"tier":"deep","provider":"claude"}, "Model for \"deep\" requests changed", "You", "low", "claude"],
    ["routing.reset", {"provider":"claude"}, "Model routing reset to defaults", "You", "low", "claude"],
    ["routing.reset", {}, "Model routing reset to defaults", "You", "low", null],
    ["provider.key", {"provider":"openai","action":"removed"}, "openai key removed", "You", "low", null],
    ["provider.key", {"provider":"openai","action":"saved"}, "openai key saved", "You", "low", null],
    ["provider.changed", {"provider":"openai","enabled":true,"privateContent":false}, "Model provider openai changed", "You", "low", "switched on · may no longer see calendar and file content"],
    ["provider.changed", {"provider":"openai","enabled":false}, "Model provider openai changed", "You", "low", "switched off"],
    ["provider.changed", {"provider":"openai","privateContent":true}, "Model provider openai changed", "You", "low", "may now see calendar and file content"],
    ["provider.changed", {"provider":"openai"}, "Model provider openai changed", "You", "low", null],
    ["provider.order", {"order":["claude","openai",7]}, "Order of model providers changed", "You", "low", "claude, openai"],
    ["provider.check", {"elsewhere":true}, "Independent check: a different provider when possible", "You", "low", null],
    ["provider.check", {"elsewhere":false}, "Independent check: the same provider", "You", "low", null],
    ["folder.workspace", {"path":"/Users/me/Assistant"}, "Workspace folder chosen", "You", "low", "/Users/me/Assistant"],
    ["folder.granted", {"path":"/Users/me/Docs","mode":"read"}, "Folder shared", "You", "low", "/Users/me/Docs · read only"],
    ["folder.granted", {"path":"/Users/me/Docs","mode":"write"}, "Folder shared", "You", "low", "/Users/me/Docs · read and change"],
    ["folder.revoked", {"path":"/Users/me/Docs"}, "Folder sharing revoked", "You", "low", "/Users/me/Docs"],
    ["rule.created", {"label":"Add todos"}, "Saved an approval", "You", "low", "Add todos"],
    ["rule.revoked", {"label":"Add todos"}, "Revoked a saved approval", "You", "low", "Add todos"],
    ["permission.changed", {"label":"Todos: change","capability":"todos.write","from":"ask","to":"allow"}, "Permission \"Todos: change\" changed", "You", "low", "ask → allow"],
    ["permission.changed", {"capability":"todos.write","from":"ask","to":"off"}, "Permission \"todos.write\" changed", "You", "low", "ask → off"],
    ["audit.truncated", {"knownSeq":90,"foundSeq":80}, "Entries were missing from the end of this log", "Blocked", "high", "It had reached entry 90 but ended at 80"],
    ["google.connected", {"account":"me@example.com","access":"read"}, "Google Calendar connected", "You", "low", "me@example.com · reading only"],
    ["google.connected", {"account":"me@example.com","access":"write"}, "Google Calendar connected", "You", "low", "me@example.com · reading and changing"],
    ["google.disconnected", {"withdrawn":false}, "Google Calendar disconnected", "You", "low", "Google could not be told"],
    ["google.disconnected", {"withdrawn":true}, "Google Calendar disconnected", "You", "low", "access withdrawn at Google"],
    ["birthdays.imported", {"added":3}, "Birthdays imported from Google Calendar", "You", "low", "3 added"],
    ["claude.auth", {"mode":"token"}, "Claude token saved", "You", "low", null],
    ["claude.auth", {"mode":"cli"}, "Claude token removed", "You", "low", null],
    ["voice.approval", {"on":true}, "Approve by voice switched on", "You", "low", null],
    ["voice.approval", {"on":false}, "Approve by voice switched off", "You", "low", null],
    ["agent.paused", {}, "Assistant paused", "You", "low", null],
    ["agent.resumed", {}, "Assistant resumed", "You", "low", null],
    ["user.todo", {"title":"Buy milk","action":"completed"}, "Todo \"Buy milk\" completed", "You", "low", null],
    ["something.new", {"any":"thing"}, "something.new", "You", "low", null],
  ])('%s %j', (kind, data, title, badge, tone, detail) => {
    const logged = entry(kind, data);
    expect(toRows([logged])).toEqual([
      { key: `seq-${logged.seq}`, seq: logged.seq, at: logged.at, title, badge: { text: badge, tone }, detail, meta: null },
    ]);
  });
});

describe('what the Activity screen says about a tool call', () => {
  const decision = (callId: string, data: Record<string, unknown> = {}): ActivityEntry =>
    entry(
      'tool.decision',
      {
        tool: 'todos_add',
        title: 'Add a todo: Buy milk',
        risk: 1,
        reasons: ['Adding a todo is low risk.'],
        engine: 'claude-subscription',
        model: 'claude-sonnet-5-5',
        ...data,
      },
      callId,
    );

  it('folds the decision, the approval and the outcome of one call into one row', () => {
    const first = decision('call-1');
    const rows = toRows(
      newestFirst(first, entry('approval', { outcome: 'approved' }, 'call-1'), entry('tool.outcome', { outcome: 'executed' }, 'call-1')),
    );
    expect(rows).toEqual([
      {
        key: 'call-1',
        seq: first.seq,
        at: first.at,
        title: 'Add a todo: Buy milk',
        badge: { text: 'Approved', tone: 'ok' },
        detail: 'Adding a todo is low risk.',
        meta: 'Low risk · Claude claude-sonnet-5-5',
      },
    ]);
  });

  it.each<[string, ActivityEntry[], string, string]>([
    ['ran without asking', [entry('tool.outcome', { outcome: 'executed' }, 'c')], 'Allowed', 'ok'],
    ['failed', [entry('tool.outcome', { outcome: 'failed' }, 'c')], 'Failed', 'medium'],
    ['was left in the inbox', [entry('tool.outcome', { outcome: 'queued' }, 'c')], 'Queued', 'medium'],
    ['was refused', [entry('tool.outcome', { outcome: 'denied' }, 'c')], 'Blocked', 'high'],
    ['has no outcome yet', [], 'Blocked', 'high'],
  ])('shows a call that %s', (_what, rest, badge, tone) => {
    const [row] = toRows(newestFirst(decision('c'), ...rest));
    expect(row?.badge).toEqual({ text: badge, tone });
  });

  it('prefers what the outcome says to the reasons, falls back to the tool name, and names the risk', () => {
    const [row] = toRows(
      newestFirst(
        decision('c', { title: '', risk: 3, reasons: ['One.', 'Two.'] }),
        entry('tool.outcome', { outcome: 'failed', detail: 'The file was not found.' }, 'c'),
      ),
    );
    expect(row).toMatchObject({ title: 'todos_add', detail: 'The file was not found.', meta: 'High risk · Claude claude-sonnet-5-5' });

    const [plain] = toRows(newestFirst(decision('d', { risk: 2, reasons: ['One.', 'Two.'] })));
    expect(plain).toMatchObject({ detail: 'One. Two.', meta: 'Medium risk · Claude claude-sonnet-5-5' });

    const [bare] = toRows(newestFirst(decision('e', { risk: 'high', reasons: [] })));
    expect(bare).toMatchObject({ detail: null, meta: 'Low risk · Claude claude-sonnet-5-5' });
  });

  it('says so when the call was approved from the inbox', () => {
    const [row] = toRows(newestFirst(decision('c', { mode: 'inbox', risk: 2 }), entry('tool.outcome', { outcome: 'executed' }, 'c')));
    expect(row?.meta).toBe('Medium risk · approved from the inbox');
  });

  it('leaves out a call whose decision is not among the entries listed', () => {
    expect(toRows([entry('tool.outcome', { outcome: 'executed' }, 'orphan')])).toEqual([]);
  });

  it('gives a rejected call and a saved approval rows of their own, though they carry a call id', () => {
    const first = decision('c');
    const rule = entry('rule.created', { label: 'Add todos' }, 'c');
    const rejected = entry('tool.rejected', { tool: 'nope', reason: 'Unknown tool' }, 'x');
    const rows = toRows(newestFirst(first, entry('tool.outcome', { outcome: 'executed' }, 'c'), rule, rejected));
    expect(rows.map((row) => [row.key, row.badge.text])).toEqual([
      [`seq-${rejected.seq}`, 'Rejected'],
      [`seq-${rule.seq}`, 'You'],
      ['c', 'Allowed'],
    ]);
  });

  it('lists rows newest first, a call standing where its decision was logged', () => {
    const early = entry('agent.paused', {});
    const call = decision('c');
    const late = entry('agent.resumed', {});
    const outcome = entry('tool.outcome', { outcome: 'executed' }, 'c');
    expect(toRows(newestFirst(early, call, late, outcome)).map((row) => row.title)).toEqual([
      'Assistant resumed',
      'Add a todo: Buy milk',
      'Assistant paused',
    ]);
  });
});
