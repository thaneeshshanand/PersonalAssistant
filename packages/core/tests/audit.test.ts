import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog } from '../src/security/audit';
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
    expect(audit.verify()).toEqual({ ok: true, checked: 5, brokenAtSeq: null });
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
