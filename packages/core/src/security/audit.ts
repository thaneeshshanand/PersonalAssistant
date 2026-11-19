import { createHash } from 'node:crypto';
import { asc, desc, eq, lt } from 'drizzle-orm';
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
  /** The log ends here but is known to have gone further: its newest entries were removed. */
  missingAfterSeq: number | null;
}

/** The furthest point the log is known to have reached. */
export interface AuditHead {
  seq: number;
  hash: string;
}

/**
 * Somewhere outside the database to remember the log's head. A chain of
 * hashes shows edits and gaps, but not the removal of the newest entries;
 * comparing against a head kept elsewhere does.
 */
export interface AuditHeadStore {
  load(): Promise<AuditHead | null>;
  save(head: AuditHead): Promise<void>;
}

/** How long to wait after an entry before recording the new head, so a burst is one write. */
const HEAD_SAVE_DELAY_MS = 300;

/** Written into the log itself when it is found to be shorter than it was. */
const TRUNCATION_KIND = 'audit.truncated';

/**
 * Append-only, hash-chained activity log. Each entry's hash covers its own
 * content and the previous entry's hash, so changing or removing any entry
 * breaks every hash after it.
 */
export class AuditLog {
  readonly #db: Db;
  readonly #clock: Clock;
  readonly #onAppend: () => void;
  readonly #headStore: AuditHeadStore | null;
  /** The furthest point reached, from the stored record or from entries written since. */
  #head: AuditHead | null = null;
  #saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(db: Db, clock: Clock, onAppend: () => void = () => {}, headStore: AuditHeadStore | null = null) {
    this.#db = db;
    this.#clock = clock;
    this.#onAppend = onAppend;
    this.#headStore = headStore;
  }

  /** Reads the recorded head. Call once at startup, before anything is appended. */
  async loadHead(): Promise<void> {
    const stored = (await this.#headStore?.load()) ?? null;
    const last = this.#last();
    const reachesRecord = stored === null || this.#hashAt(stored.seq) === stored.hash;
    // Entries written just before a crash can be ahead of the record, which is
    // fine. A log that stops short of the record has lost entries: keep the
    // record so that verify() reports it and the next entry notes it.
    this.#head = reachesRecord ? last : stored;
    if (reachesRecord && last !== null && last.hash !== stored?.hash) this.#scheduleHeadSave();
  }

  #last(): AuditHead | null {
    const row = this.#db
      .select({ seq: schema.auditLog.seq, hash: schema.auditLog.hash })
      .from(schema.auditLog)
      .orderBy(desc(schema.auditLog.seq))
      .limit(1)
      .get();
    return row ?? null;
  }

  #hashAt(seq: number): string | null {
    const row = this.#db
      .select({ hash: schema.auditLog.hash })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.seq, seq))
      .get();
    return row?.hash ?? null;
  }

  /** Records the head now rather than after the usual short delay. */
  async flushHead(): Promise<void> {
    if (this.#saveTimer !== null) clearTimeout(this.#saveTimer);
    this.#saveTimer = null;
    if (this.#head !== null) await this.#headStore?.save(this.#head);
  }

  append(record: AuditRecord): void {
    const known = this.#head;
    this.#head = this.#db.transaction((tx) => {
      const insert = (previous: AuditHead | null, entry: HashedFields): AuditHead => {
        const prevHash = previous?.hash ?? GENESIS_HASH;
        const hash = hashEntry(prevHash, entry);
        const inserted = tx.insert(schema.auditLog).values({ ...entry, prevHash, hash }).run();
        return { seq: Number(inserted.lastInsertRowid), hash };
      };
      let last: AuditHead | null =
        tx
          .select({ seq: schema.auditLog.seq, hash: schema.auditLog.hash })
          .from(schema.auditLog)
          .orderBy(desc(schema.auditLog.seq))
          .limit(1)
          .get() ?? null;
      // The log should end exactly where this process last left it. If it does
      // not, entries were removed: say so in the log before carrying on, so the
      // fact stays on record after the head has moved past it.
      if (known !== null && last?.hash !== known.hash) {
        const note = { kind: TRUNCATION_KIND, actor: 'system' as const, data: { knownSeq: known.seq, foundSeq: last?.seq ?? 0 } };
        last = insert(last, this.#fields(note));
      }
      return insert(last, this.#fields(record));
    });
    this.#scheduleHeadSave();
    this.#onAppend();
  }

  #fields(record: AuditRecord): HashedFields {
    return {
      at: this.#clock.now().toISOString(),
      kind: record.kind,
      actor: record.actor,
      callId: record.callId ?? null,
      conversationId: record.conversationId ?? null,
      turnId: record.turnId ?? null,
      data: JSON.stringify(canonical(record.data)),
    };
  }

  #scheduleHeadSave(): void {
    if (this.#headStore === null || this.#saveTimer !== null) return;
    this.#saveTimer = setTimeout(() => {
      this.#saveTimer = null;
      // A failed save leaves the record behind the log, which is harmless.
      if (this.#head !== null) void this.#headStore?.save(this.#head).catch(() => {});
    }, HEAD_SAVE_DELAY_MS);
    this.#saveTimer.unref?.();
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

  /**
   * Recomputes the whole chain and reports the first entry that does not
   * match, then checks that the log still reaches as far as it is known to have.
   */
  verify(): AuditVerification {
    const rows = this.#db.select().from(schema.auditLog).orderBy(asc(schema.auditLog.seq)).all();
    const hashes = new Map<number, string>();
    let cutShortAfter: number | null = null;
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
        return { ok: false, checked: rows.length, brokenAtSeq: row.seq, missingAfterSeq: null };
      }
      prevHash = row.hash;
      previousSeq = row.seq;
      hashes.set(row.seq, row.hash);
      if (row.kind === TRUNCATION_KIND && cutShortAfter === null) cutShortAfter = foundSeqOf(row.data);
    }
    // The chain is sound as far as it goes. Does it go as far as it should?
    const head = this.#head;
    if (head !== null && hashes.get(head.seq) !== head.hash) cutShortAfter ??= previousSeq;
    return { ok: cutShortAfter === null, checked: rows.length, brokenAtSeq: null, missingAfterSeq: cutShortAfter };
  }
}

interface HashedFields {
  at: string;
  kind: string;
  actor: 'agent' | 'user' | 'system';
  callId: string | null;
  conversationId: string | null;
  turnId: string | null;
  data: string;
}

/** Where the log ended when a truncation note was written. */
function foundSeqOf(data: string): number {
  try {
    const value = (JSON.parse(data) as { foundSeq?: unknown }).foundSeq;
    return typeof value === 'number' ? value : 0;
  } catch {
    return 0;
  }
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
