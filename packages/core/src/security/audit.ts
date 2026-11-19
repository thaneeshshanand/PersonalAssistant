import { createHash } from 'node:crypto';
import { asc, desc, lt } from 'drizzle-orm';
import type { ActivityEntry } from '@assistant/protocol';
import { schema, type Db } from '../db/drizzle';
import type { Clock } from '../ports';

const GENESIS_HASH = '0'.repeat(64);

export interface AuditRecord {
  kind: string;
  actor: 'agent' | 'user' | 'system';
  callId?: string | null;
  conversationId?: string | null;
  turnId?: string | null;
  data: Record<string, unknown>;
}

export interface AuditVerification {
  ok: boolean;
  checked: number;
  brokenAtSeq: number | null;
}

/**
 * Append-only, hash-chained activity log. Each entry's hash covers its own
 * content and the previous entry's hash, so changing or removing any entry
 * breaks every hash after it.
 */
export class AuditLog {
  readonly #db: Db;
  readonly #clock: Clock;
  readonly #onAppend: () => void;

  constructor(db: Db, clock: Clock, onAppend: () => void = () => {}) {
    this.#db = db;
    this.#clock = clock;
    this.#onAppend = onAppend;
  }

  append(record: AuditRecord): void {
    const at = this.#clock.now().toISOString();
    const data = JSON.stringify(canonical(record.data));
    const entry = {
      at,
      kind: record.kind,
      actor: record.actor,
      callId: record.callId ?? null,
      conversationId: record.conversationId ?? null,
      turnId: record.turnId ?? null,
      data,
    };
    this.#db.transaction((tx) => {
      const last = tx
        .select({ hash: schema.auditLog.hash })
        .from(schema.auditLog)
        .orderBy(desc(schema.auditLog.seq))
        .limit(1)
        .get();
      const prevHash = last?.hash ?? GENESIS_HASH;
      tx.insert(schema.auditLog)
        .values({ ...entry, prevHash, hash: hashEntry(prevHash, entry) })
        .run();
    });
    this.#onAppend();
  }

  list(limit = 100, beforeSeq?: number): ActivityEntry[] {
    const rows = this.#db
      .select()
      .from(schema.auditLog)
      .where(beforeSeq === undefined ? undefined : lt(schema.auditLog.seq, beforeSeq))
      .orderBy(desc(schema.auditLog.seq))
      .limit(limit)
      .all();
    return rows.map((row) => ({
      seq: row.seq,
      at: row.at,
      kind: row.kind,
      actor: row.actor,
      callId: row.callId,
      conversationId: row.conversationId,
      turnId: row.turnId,
      data: JSON.parse(row.data) as Record<string, unknown>,
    }));
  }

  /** Recomputes the whole chain and reports the first entry that does not match. */
  verify(): AuditVerification {
    const rows = this.#db.select().from(schema.auditLog).orderBy(asc(schema.auditLog.seq)).all();
    let prevHash = GENESIS_HASH;
    let previousSeq = 0;
    for (const row of rows) {
      const expected = hashEntry(prevHash, {
        at: row.at,
        kind: row.kind,
        actor: row.actor,
        callId: row.callId,
        conversationId: row.conversationId,
        turnId: row.turnId,
        data: row.data,
      });
      // A gap in the sequence means an entry was removed.
      const contiguous = row.seq === previousSeq + 1;
      if (!contiguous || row.prevHash !== prevHash || row.hash !== expected) {
        return { ok: false, checked: rows.length, brokenAtSeq: row.seq };
      }
      prevHash = row.hash;
      previousSeq = row.seq;
    }
    return { ok: true, checked: rows.length, brokenAtSeq: null };
  }
}

interface HashedFields {
  at: string;
  kind: string;
  actor: string;
  callId: string | null;
  conversationId: string | null;
  turnId: string | null;
  data: string;
}

function hashEntry(prevHash: string, entry: HashedFields): string {
  const material = JSON.stringify([
    prevHash,
    entry.at,
    entry.kind,
    entry.actor,
    entry.callId,
    entry.conversationId,
    entry.turnId,
    entry.data,
  ]);
  return createHash('sha256').update(material).digest('hex');
}

/** Sorts object keys so the same data always serialises to the same string. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = canonical((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}
