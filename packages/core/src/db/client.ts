import { chmodSync, existsSync } from 'node:fs';
// `better-sqlite3` is aliased in package.json to better-sqlite3-multiple-ciphers,
// the build with encryption support. Drizzle imports the same name, so both
// share one module.
import Database from 'better-sqlite3';

export type SqliteDatabase = Database.Database;

export const DATABASE_CIPHER = 'sqlcipher';

/** Thrown when the database cannot be read with the key it was given. */
export class DatabaseKeyError extends Error {
  constructor() {
    super('The database could not be opened with the stored key.');
    this.name = 'DatabaseKeyError';
  }
}

export interface OpenDatabaseOptions {
  path: string;
  /** 32 random bytes as 64 lowercase hex characters. */
  keyHex: string;
}

const KEY_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Opens (or creates) the encrypted database. Every page on disk is encrypted;
 * without the key the file is unreadable.
 */
export function openDatabase({ path, keyHex }: OpenDatabaseOptions): SqliteDatabase {
  // The key is interpolated into a PRAGMA, so its shape is checked first.
  if (!KEY_PATTERN.test(keyHex)) {
    throw new Error('Database key must be 32 bytes encoded as lowercase hex.');
  }

  const existed = existsSync(path);
  const db = new Database(path);
  try {
    db.pragma(`cipher='${DATABASE_CIPHER}'`);
    db.pragma(`key="x'${keyHex}'"`);
    // The key is only checked when a page is first read, so force that now.
    db.prepare('SELECT count(*) FROM sqlite_master').get();
  } catch {
    db.close();
    throw new DatabaseKeyError();
  }

  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('secure_delete = ON');

  if (!existed) restrictToOwner(path);
  return db;
}

function restrictToOwner(path: string): void {
  try {
    chmodSync(path, 0o600);
  } catch {
    // Not every filesystem supports POSIX modes; the encryption still holds.
  }
}
