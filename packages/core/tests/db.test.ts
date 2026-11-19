import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseKeyError, openDatabase } from '../src/db/client';

const MARKER = 'PLAINTEXT_MARKER_dentist_appointment_4711';
const newKey = () => randomBytes(32).toString('hex');

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'assistant-db-'));
  path = join(dir, 'test.db');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function createWithMarker(keyHex: string): void {
  const db = openDatabase({ path, keyHex });
  db.exec('CREATE TABLE notes (body TEXT NOT NULL)');
  db.prepare('INSERT INTO notes (body) VALUES (?)').run(MARKER);
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.close();
}

describe('encrypted database', () => {
  it('stores nothing readable on disk', () => {
    createWithMarker(newKey());

    const bytes = readFileSync(path);
    expect(bytes.subarray(0, 15).toString('latin1')).not.toBe('SQLite format 3');
    expect(bytes.includes(Buffer.from(MARKER))).toBe(false);
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(path + suffix)) {
        expect(readFileSync(path + suffix).includes(Buffer.from(MARKER))).toBe(false);
      }
    }
  });

  it('reads its data back with the right key', () => {
    const key = newKey();
    createWithMarker(key);

    const db = openDatabase({ path, keyHex: key });
    const row = db.prepare('SELECT body FROM notes').get() as { body: string };
    db.close();
    expect(row.body).toBe(MARKER);
  });

  it('refuses the wrong key', () => {
    createWithMarker(newKey());
    expect(() => openDatabase({ path, keyHex: newKey() })).toThrow(DatabaseKeyError);
  });

  it('cannot be read with no key at all', () => {
    createWithMarker(newKey());
    const plain = new Database(path);
    expect(() => plain.prepare('SELECT count(*) FROM sqlite_master').get()).toThrow();
    plain.close();
  });

  it('rejects keys that are not 64 hex characters before touching the file', () => {
    for (const bad of ['', 'abc', 'A'.repeat(64), `${'a'.repeat(62)}';`, 'g'.repeat(64)]) {
      expect(() => openDatabase({ path, keyHex: bad })).toThrow(/32 bytes/);
    }
    expect(existsSync(path)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('creates the file readable by its owner only', () => {
    createWithMarker(newKey());
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});
