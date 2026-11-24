import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog, type AuditHead, type AuditHeadStore } from '../src/security/audit';
import { createTestDb, fixedClock, type TestDb } from './helpers';

let testDb: TestDb;
let audit: AuditLog;

beforeEach(() => {
  const clock = fixedClock();
  testDb = createTestDb(clock);
  audit = new AuditLog(testDb.db, clock);
  for (let index = 1; index <= 5; index++) {
    audit.append({ kind: 'tool.decision', actor: 'agent', callId: `call-${index}`, data: { index, b: 1, a: 2 } });
  }
});

afterEach(() => testDb.cleanup());

describe('audit log', () => {
  it('lists entries newest first and pages backwards', () => {
    const firstPage = audit.list(2);
    expect(firstPage.map((entry) => entry.seq)).toEqual([5, 4]);
    expect(audit.list(2, 4).map((entry) => entry.seq)).toEqual([3, 2]);
    expect(firstPage[0]?.data).toEqual({ index: 5, a: 2, b: 1 });
  });

  it('verifies an untouched log', () => {
    expect(audit.verify()).toEqual({ ok: true, checked: 5, brokenAtSeq: null, missingAfterSeq: null });
  });

  it('detects an edited entry', () => {
    testDb.sqlite.prepare("UPDATE audit_log SET data = '{\"index\":999}' WHERE seq = 3").run();
    expect(audit.verify()).toMatchObject({ ok: false, brokenAtSeq: 3 });
  });

  it('detects an entry whose actor was rewritten', () => {
    testDb.sqlite.prepare("UPDATE audit_log SET actor = 'user' WHERE seq = 2").run();
    expect(audit.verify()).toMatchObject({ ok: false, brokenAtSeq: 2 });
  });

  it('detects a removed entry', () => {
    testDb.sqlite.prepare('DELETE FROM audit_log WHERE seq = 2').run();
    expect(audit.verify()).toMatchObject({ ok: false, brokenAtSeq: 3 });
  });

  it('detects an entry replaced together with its own hash', () => {
    // Recomputing one row's hash is not enough: the next row still points at the old one.
    testDb.sqlite.prepare("UPDATE audit_log SET data = '{}', hash = ? WHERE seq = 4").run('f'.repeat(64));
    expect(audit.verify()).toMatchObject({ ok: false, brokenAtSeq: 4 });
  });
});

/** Stands in for the record of the log's head that is kept outside the database. */
function memoryHeadStore(initial: AuditHead | null = null): AuditHeadStore & { head: AuditHead | null; saves: number } {
  const store = {
    head: initial,
    saves: 0,
    load: async () => store.head,
    save: async (head: AuditHead) => {
      store.head = head;
      store.saves += 1;
    },
  };
  return store;
}

describe('audit log: entries removed from the end', () => {
  const lastEntry = (): AuditHead =>
    testDb.sqlite.prepare('SELECT seq, hash FROM audit_log ORDER BY seq DESC LIMIT 1').get() as AuditHead;
  /** Removes the newest entries the way someone covering their tracks would, counter included. */
  const cutBackTo = (seq: number): void => {
    testDb.sqlite.prepare('DELETE FROM audit_log WHERE seq > ?').run(seq);
    testDb.sqlite.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'audit_log'").run(seq);
  };

  it('notices while running: the chain alone would still look whole', () => {
    cutBackTo(3);
    expect(audit.verify()).toEqual({ ok: false, checked: 3, brokenAtSeq: null, missingAfterSeq: 3 });
  });

  it('writes the loss into the log before the next entry, so it stays on record', () => {
    cutBackTo(3);
    audit.append({ kind: 'tool.decision', actor: 'agent', data: { index: 6 } });

    const [newest, note] = audit.list(2);
    expect(newest).toMatchObject({ seq: 5, kind: 'tool.decision' });
    expect(note).toMatchObject({ seq: 4, kind: 'audit.truncated', actor: 'system', data: { knownSeq: 5, foundSeq: 3 } });
    // The chain is whole again, but the log still says it was cut short.
    expect(audit.verify()).toEqual({ ok: false, checked: 5, brokenAtSeq: null, missingAfterSeq: 3 });
  });

  it('notices after a restart, from the head recorded outside the database', async () => {
    const store = memoryHeadStore(lastEntry());
    cutBackTo(2);

    const reopened = new AuditLog(testDb.db, fixedClock(), () => {}, store);
    await reopened.loadHead();
    expect(reopened.verify()).toMatchObject({ ok: false, brokenAtSeq: null, missingAfterSeq: 2 });

    reopened.append({ kind: 'agent.paused', actor: 'user', data: {} });
    expect(reopened.list(2).map((entry) => entry.kind)).toEqual(['agent.paused', 'audit.truncated']);
    expect(reopened.verify()).toMatchObject({ ok: false, missingAfterSeq: 2 });
  });

  it('notices a whole log swapped for an empty one', async () => {
    const store = memoryHeadStore(lastEntry());
    testDb.sqlite.prepare('DELETE FROM audit_log').run();

    const reopened = new AuditLog(testDb.db, fixedClock(), () => {}, store);
    await reopened.loadHead();
    expect(reopened.verify()).toEqual({ ok: false, checked: 0, brokenAtSeq: null, missingAfterSeq: 0 });
  });

  it('accepts a log that got ahead of the record, as after a crash, and catches the record up', async () => {
    const third = testDb.sqlite.prepare('SELECT seq, hash FROM audit_log WHERE seq = 3').get() as AuditHead;
    const store = memoryHeadStore(third);

    const reopened = new AuditLog(testDb.db, fixedClock(), () => {}, store);
    await reopened.loadHead();
    expect(reopened.verify()).toMatchObject({ ok: true, checked: 5 });
    await reopened.flushHead();
    expect(store.head).toEqual(lastEntry());

    // From here on, losing entries 4 and 5 would be noticed too.
    cutBackTo(3);
    expect(reopened.verify()).toMatchObject({ ok: false, missingAfterSeq: 3 });
  });

  it('adopts the log as it stands when there is no record yet', async () => {
    const store = memoryHeadStore();
    const reopened = new AuditLog(testDb.db, fixedClock(), () => {}, store);
    await reopened.loadHead();
    expect(reopened.verify()).toMatchObject({ ok: true, checked: 5 });
    await reopened.flushHead();
    expect(store.head).toEqual(lastEntry());
  });

  it('records the head once for a burst of entries', async () => {
    const store = memoryHeadStore();
    const fresh = new AuditLog(testDb.db, fixedClock(), () => {}, store);
    await fresh.loadHead();
    for (let index = 0; index < 20; index++) fresh.append({ kind: 'tool.decision', actor: 'agent', data: { index } });
    await fresh.flushHead();
    expect(store.saves).toBe(1);
    expect(store.head).toEqual(lastEntry());
    expect(fresh.verify()).toMatchObject({ ok: true, checked: 25 });
  });
});

describe('audit log: spoken answers (D-109)', () => {
  it('records that a spoken change was confirmed aloud, and a typed one was not asked about', async () => {
    const { startHarness } = await import('./helpers');
    const h = await startHarness(async (turn) => {
      const result = await turn.callTool('todo_add', { title: turn.userMessage });
      turn.say(result.ok ? 'added' : 'not added');
    });
    try {
      h.answerAloud('approve', 'deny');
      await h.client.call('chat.send', { text: 'spoken milk', spoken: true });
      await h.waitFor(([topic, data]) => topic === 'chat.event' && (data as { type: string }).type === 'turn_finished');
      expect((await h.runTurn('typed eggs')).text).toBe('added');

      const { entries } = await h.client.call('activity.list', { limit: 50 });
      const decisions = entries.filter((entry) => entry.kind === 'tool.decision').reverse();
      expect(decisions.map((entry) => [entry.data['decision'], entry.data['spoken'], entry.data['spokenAnswer']])).toEqual([
        ['ask', true, true],
        ['allow', false, false],
      ]);
      const answers = entries.filter((entry) => entry.kind === 'approval');
      expect(answers.map((entry) => [entry.actor, entry.data['outcome'], entry.data['via']])).toEqual([['user', 'approved', 'voice']]);
      // Entries about speech keep the log whole like any other.
      expect((await h.client.call('activity.verify', {})).ok).toBe(true);
    } finally {
      h.stop();
    }
  });
});
