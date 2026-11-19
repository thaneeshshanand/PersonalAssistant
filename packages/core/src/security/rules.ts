import { randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { ApprovalRule } from '@assistant/protocol';
import { schema, type Db } from '../db/drizzle';
import type { Clock } from '../ports';

/**
 * Standing approvals. A rule exists only because the user chose "always
 * allow" on an approval card, and it covers one tool and one narrowly defined
 * kind of action within it.
 */
export class RuleStore {
  readonly #db: Db;
  readonly #clock: Clock;

  constructor(db: Db, clock: Clock) {
    this.#db = db;
    this.#clock = clock;
  }

  has(tool: string, scopeKey: string): boolean {
    return this.#find(tool, scopeKey) !== undefined;
  }

  /** Notes that a rule was relied on, so the user can see which ones are in use. */
  recordUse(tool: string, scopeKey: string): void {
    const row = this.#find(tool, scopeKey);
    if (!row) return;
    this.#db
      .update(schema.approvalRules)
      .set({ lastUsedAt: this.#clock.now().toISOString(), useCount: sql`${schema.approvalRules.useCount} + 1` })
      .where(eq(schema.approvalRules.id, row.id))
      .run();
  }

  add(tool: string, scopeKey: string, label: string): ApprovalRule {
    const existing = this.#find(tool, scopeKey);
    if (existing) return toRule(existing);
    const row = {
      id: randomUUID(),
      tool,
      scopeKey,
      label,
      createdAt: this.#clock.now().toISOString(),
      lastUsedAt: null,
      useCount: 0,
      revokedAt: null,
    };
    this.#db.insert(schema.approvalRules).values(row).run();
    return toRule(row);
  }

  list(): ApprovalRule[] {
    return this.#db
      .select()
      .from(schema.approvalRules)
      .where(isNull(schema.approvalRules.revokedAt))
      .all()
      .map(toRule);
  }

  revoke(id: string): ApprovalRule | null {
    const row = this.#db
      .select()
      .from(schema.approvalRules)
      .where(and(eq(schema.approvalRules.id, id), isNull(schema.approvalRules.revokedAt)))
      .get();
    if (!row) return null;
    this.#db
      .update(schema.approvalRules)
      .set({ revokedAt: this.#clock.now().toISOString() })
      .where(eq(schema.approvalRules.id, id))
      .run();
    return toRule(row);
  }

  #find(tool: string, scopeKey: string): typeof schema.approvalRules.$inferSelect | undefined {
    return this.#db
      .select()
      .from(schema.approvalRules)
      .where(
        and(
          eq(schema.approvalRules.tool, tool),
          eq(schema.approvalRules.scopeKey, scopeKey),
          isNull(schema.approvalRules.revokedAt),
        ),
      )
      .get();
  }
}

function toRule(row: typeof schema.approvalRules.$inferSelect): ApprovalRule {
  return {
    id: row.id,
    tool: row.tool,
    label: row.label,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    useCount: row.useCount,
  };
}
