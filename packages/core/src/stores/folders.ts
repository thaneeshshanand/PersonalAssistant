import { randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import type { FolderAccess, FolderMode } from '@assistant/protocol';
import { schema, type Db } from '../db/drizzle';
import type { Clock } from '../ports';
import { checkShareable, type FolderRoot, type PathEnvironment } from '../security/paths';
import { MS_PER_DAY } from '../time';

type Row = typeof schema.folderAccess.$inferSelect;


/** Raised when a folder cannot be shared; the message is safe to show the user. */
export class FolderRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FolderRefused';
  }
}

/**
 * Which folders the agent may reach. Rows are added and revoked only by
 * client API handlers acting on a folder the user picked in the system dialog.
 */
export class FolderStore {
  readonly #db: Db;
  readonly #clock: Clock;
  readonly #environment: PathEnvironment;

  constructor(db: Db, clock: Clock, environment: PathEnvironment) {
    this.#db = db;
    this.#clock = clock;
    this.#environment = environment;
  }

  workspace(): FolderAccess | null {
    const row = this.#active().find((candidate) => candidate.kind === 'workspace');
    return row ? toAccess(row) : null;
  }

  grants(): FolderAccess[] {
    return this.#active()
      .filter((row) => row.kind === 'grant')
      .map(toAccess);
  }

  /** The folders in force right now, for the path guard. */
  roots(): FolderRoot[] {
    return this.#active().map((row) => ({ id: row.id, kind: row.kind, path: row.path, mode: row.mode }));
  }

  /** Replaces the workspace. It is always read-write and never expires. */
  setWorkspace(picked: string): FolderAccess {
    const realPath = this.#shareable(picked);
    const now = this.#clock.now().toISOString();
    const row: Row = {
      id: randomUUID(),
      kind: 'workspace',
      path: realPath,
      mode: 'read-write',
      grantedAt: now,
      expiresAt: null,
      revokedAt: null,
    };
    this.#db.transaction((tx) => {
      tx.update(schema.folderAccess)
        .set({ revokedAt: now })
        .where(and(eq(schema.folderAccess.kind, 'workspace'), isNull(schema.folderAccess.revokedAt)))
        .run();
      tx.insert(schema.folderAccess).values(row).run();
    });
    return toAccess(row);
  }

  grant(picked: string, mode: FolderMode, expiresInDays: number | null): FolderAccess {
    const realPath = this.#shareable(picked);
    const now = this.#clock.now();
    const row: Row = {
      id: randomUUID(),
      kind: 'grant',
      path: realPath,
      mode,
      grantedAt: now.toISOString(),
      expiresAt:
        expiresInDays === null ? null : new Date(now.getTime() + expiresInDays * MS_PER_DAY).toISOString(),
      revokedAt: null,
    };
    this.#db.insert(schema.folderAccess).values(row).run();
    return toAccess(row);
  }

  /** Revokes a grant. The workspace cannot be revoked, only replaced. */
  revoke(id: string): FolderAccess | null {
    const row = this.#active().find((candidate) => candidate.id === id && candidate.kind === 'grant');
    if (!row) return null;
    this.#db
      .update(schema.folderAccess)
      .set({ revokedAt: this.#clock.now().toISOString() })
      .where(eq(schema.folderAccess.id, id))
      .run();
    return toAccess(row);
  }

  #shareable(picked: string): string {
    const checked = checkShareable(picked, this.#environment);
    if (!checked.ok) throw new FolderRefused(checked.reason);
    return checked.realPath;
  }

  /** Not revoked and not past its expiry. */
  #active(): Row[] {
    const now = this.#clock.now().getTime();
    return this.#db
      .select()
      .from(schema.folderAccess)
      .where(isNull(schema.folderAccess.revokedAt))
      .all()
      .filter((row) => row.expiresAt === null || new Date(row.expiresAt).getTime() > now);
  }
}

function toAccess(row: Row): FolderAccess {
  return {
    id: row.id,
    kind: row.kind,
    path: row.path,
    mode: row.mode,
    grantedAt: row.grantedAt,
    expiresAt: row.expiresAt,
  };
}
