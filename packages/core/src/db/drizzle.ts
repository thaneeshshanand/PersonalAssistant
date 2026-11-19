import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { SqliteDatabase } from './client';
import * as schema from './schema';

export type Db = BetterSQLite3Database<typeof schema>;

export function createDb(sqlite: SqliteDatabase): Db {
  return drizzle(sqlite, { schema });
}

export { schema };
