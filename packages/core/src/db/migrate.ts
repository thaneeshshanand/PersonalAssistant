import type { SqliteDatabase } from './client';

export interface Migration {
  /** Position in the sequence, starting at 1. */
  id: number;
  name: string;
  statements: string[];
}

/**
 * Applies any migrations that have not run yet, each in its own transaction,
 * and returns the resulting schema version.
 */
export function migrate(db: SqliteDatabase, migrations: Migration[], now: () => Date): number {
  db.exec(`
    CREATE TABLE IF NOT EXISTS __migrations (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )
  `);

  const applied = new Set(
    (db.prepare('SELECT id FROM __migrations').all() as Array<{ id: number }>).map((row) => row.id),
  );
  const record = db.prepare('INSERT INTO __migrations (id, name, applied_at) VALUES (?, ?, ?)');

  const ordered = migrations.slice().sort((a, b) => a.id - b.id);
  for (const migration of ordered) {
    if (applied.has(migration.id)) continue;
    const apply = db.transaction(() => {
      for (const statement of migration.statements) db.exec(statement);
      record.run(migration.id, migration.name, now().toISOString());
    });
    apply();
  }

  const row = db.prepare('SELECT COALESCE(MAX(id), 0) AS version FROM __migrations').get() as {
    version: number;
  };
  return row.version;
}
