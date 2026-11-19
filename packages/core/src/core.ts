import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { api, createDispatcher, type RpcHandler, type SystemStatus } from '@assistant/protocol';
import { DATABASE_CIPHER, openDatabase, type SqliteDatabase } from './db/client';
import { migrate } from './db/migrate';
import { migrations } from './db/migrations.generated';
import { systemClock, type Clock, type SecretStore } from './ports';
import { CORE_VERSION } from './version';

const DATABASE_FILE = 'assistant.db';
const DATABASE_KEY_NAME = 'db.key';

export interface CoreOptions {
  /** Directory the core owns. Created with owner-only access if missing. */
  dataDir: string;
  appVersion: string;
  secrets: SecretStore;
  clock?: Clock;
}

export interface Core {
  /** Serves the public API. Hand this to an RpcPeer. */
  readonly handleRequest: RpcHandler;
  status(): SystemStatus;
  close(): void;
}

/** Raised when a database is present but the key that unlocks it is not. */
export class MissingDatabaseKeyError extends Error {
  constructor() {
    super(
      'A database exists but its encryption key is missing from the secret store. ' +
        'Refusing to start rather than create a new key that could not read it.',
    );
    this.name = 'MissingDatabaseKeyError';
  }
}

export async function createCore(options: CoreOptions): Promise<Core> {
  const clock = options.clock ?? systemClock;
  const startedAt = clock.now().toISOString();

  mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
  const databasePath = join(options.dataDir, DATABASE_FILE);

  const keyHex = await resolveDatabaseKey(options.secrets, databasePath);
  const db: SqliteDatabase = openDatabase({ path: databasePath, keyHex });
  const schemaVersion = migrate(db, migrations, () => clock.now());

  const status = (): SystemStatus => ({
    appVersion: options.appVersion,
    coreVersion: CORE_VERSION,
    startedAt,
    database: { encrypted: true, cipher: DATABASE_CIPHER, schemaVersion },
    runtime: { node: process.versions.node, platform: process.platform },
  });

  const handleRequest = createDispatcher(api, {
    'system.status': () => status(),
  });

  return {
    handleRequest,
    status,
    close: () => db.close(),
  };
}

async function resolveDatabaseKey(secrets: SecretStore, databasePath: string): Promise<string> {
  const existing = await secrets.get(DATABASE_KEY_NAME);
  if (existing) return existing;
  if (existsSync(databasePath)) throw new MissingDatabaseKeyError();
  const keyHex = randomBytes(32).toString('hex');
  await secrets.set(DATABASE_KEY_NAME, keyHex);
  return keyHex;
}
