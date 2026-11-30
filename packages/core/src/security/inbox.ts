import { randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import type { PendingAction, RiskTier, SecondOpinion } from '@assistant/protocol';
import { schema, type Db } from '../db/drizzle';
import type { Clock } from '../ports';
import { MS_PER_DAY } from '../time';

/** How long a deferred action waits before it lapses. */
export const INBOX_EXPIRY_DAYS = 7;
/** One run cannot queue more than this; a runaway or manipulated run cannot flood the inbox. */
export const MAX_PENDING_PER_RUN = 10;
export const MAX_PENDING_TOTAL = 50;


type Row = typeof schema.pendingActions.$inferSelect;

export interface DeferredCall {
  taskId: string;
  taskRunId: string;
  taskName: string;
  tool: string;
  /** The tool input exactly as it passed validation. */
  input: unknown;
  title: string;
  fields: Array<{ label: string; value: string }>;
  risk: RiskTier;
  reasons: string[];
  secondOpinion: SecondOpinion | null;
  /** The run had read outside content when it asked for this. */
  tainted: boolean;
}

/** What is needed to carry out a stored action once the user approves it. */
export interface StoredAction {
  id: string;
  tool: string;
  input: unknown;
  taskName: string;
  tainted: boolean;
}

/**
 * Actions that an unattended run wanted to take but could not approve itself.
 * Nothing here runs until a client resolves it on the user's behalf, and then
 * exactly the stored action runs; the model is not consulted again.
 */
export class InboxStore {
  readonly #db: Db;
  readonly #clock: Clock;
  readonly #changed: () => void;

  constructor(db: Db, clock: Clock, changed: () => void) {
    this.#db = db;
    this.#clock = clock;
    this.#changed = changed;
  }

  /** Stores an action for later approval. Returns null when a limit has been reached. */
  defer(call: DeferredCall): PendingAction | null {
    const pending = this.#pending();
    if (pending.length >= MAX_PENDING_TOTAL) return null;
    if (pending.filter((row) => row.taskRunId === call.taskRunId).length >= MAX_PENDING_PER_RUN) return null;

    const now = this.#clock.now();
    const row: Row = {
      id: randomUUID(),
      taskId: call.taskId,
      taskRunId: call.taskRunId,
      taskName: call.taskName,
      tool: call.tool,
      input: JSON.stringify(call.input),
      title: call.title,
      fields: JSON.stringify(call.fields),
      risk: call.risk,
      reasons: JSON.stringify(call.reasons),
      secondOpinion: call.secondOpinion === null ? null : JSON.stringify(call.secondOpinion),
      tainted: call.tainted,
      status: 'pending',
      detail: null,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + INBOX_EXPIRY_DAYS * MS_PER_DAY).toISOString(),
      resolvedAt: null,
    };
    this.#db.insert(schema.pendingActions).values(row).run();
    this.#changed();
    return toPending(row);
  }

  list(): PendingAction[] {
    return this.#pending().map(toPending);
  }

  count(): number {
    return this.#pending().length;
  }

  /** How many actions a run has left waiting. */
  queuedBy(taskRunId: string): number {
    return this.#pending().filter((row) => row.taskRunId === taskRunId).length;
  }

  /** The stored action behind a pending item, or null if it is gone or has lapsed. */
  find(id: string): StoredAction | null {
    const row = this.#pending().find((candidate) => candidate.id === id);
    if (!row) return null;
    return {
      id: row.id,
      tool: row.tool,
      input: JSON.parse(row.input) as unknown,
      taskName: row.taskName,
      tainted: row.tainted,
    };
  }

  /** Closes an item. Its stored input and details are dropped; only the outcome is kept. */
  resolve(id: string, status: 'executed' | 'denied' | 'failed', detail: string | null): void {
    this.#db
      .update(schema.pendingActions)
      .set({ status, detail, input: '{}', fields: '[]', resolvedAt: this.#clock.now().toISOString() })
      .where(and(eq(schema.pendingActions.id, id), eq(schema.pendingActions.status, 'pending')))
      .run();
    this.#changed();
  }

  /** Marks lapsed items as expired. Returns how many there were. */
  expire(): number {
    const now = this.#clock.now().toISOString();
    const lapsed = this.#db
      .select()
      .from(schema.pendingActions)
      .where(eq(schema.pendingActions.status, 'pending'))
      .all()
      .filter((row) => row.expiresAt <= now);
    for (const row of lapsed) {
      this.#db
        .update(schema.pendingActions)
        .set({ status: 'expired', input: '{}', fields: '[]', resolvedAt: now })
        .where(eq(schema.pendingActions.id, row.id))
        .run();
    }
    if (lapsed.length > 0) this.#changed();
    return lapsed.length;
  }

  /** Pending and not yet lapsed, oldest first. */
  #pending(): Row[] {
    const now = this.#clock.now().toISOString();
    return this.#db
      .select()
      .from(schema.pendingActions)
      .where(eq(schema.pendingActions.status, 'pending'))
      .orderBy(asc(schema.pendingActions.createdAt))
      .all()
      .filter((row) => row.expiresAt > now);
  }
}

function toPending(row: Row): PendingAction {
  return {
    id: row.id,
    taskName: row.taskName,
    tool: row.tool,
    title: row.title,
    fields: JSON.parse(row.fields) as PendingAction['fields'],
    risk: row.risk,
    reasons: JSON.parse(row.reasons) as string[],
    secondOpinion: row.secondOpinion === null ? null : (JSON.parse(row.secondOpinion) as SecondOpinion),
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
  };
}
