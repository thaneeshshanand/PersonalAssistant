import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, createClient, createTransportPair, RpcPeer } from '@assistant/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, MemorySecretStore, MissingDatabaseKeyError } from '../src';

let root: string;
let dataDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'assistant-core-'));
  dataDir = join(root, 'data');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('core startup', () => {
  it('creates a database key on first start and reuses it afterwards', async () => {
    const secrets = new MemorySecretStore();

    const first = await createCore({ dataDir, appVersion: 'test', secrets });
    const key = await secrets.get('db.key');
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    first.close();

    const second = await createCore({ dataDir, appVersion: 'test', secrets });
    expect(await secrets.get('db.key')).toBe(key);
    expect(second.status().database.schemaVersion).toBeGreaterThanOrEqual(1);
    second.close();
  });

  it('refuses to start when the database exists but its key is gone', async () => {
    const first = await createCore({ dataDir, appVersion: 'test', secrets: new MemorySecretStore() });
    first.close();

    await expect(
      createCore({ dataDir, appVersion: 'test', secrets: new MemorySecretStore() }),
    ).rejects.toBeInstanceOf(MissingDatabaseKeyError);
  });

  it.skipIf(process.platform === 'win32')('creates its data directory for the owner only', async () => {
    const core = await createCore({ dataDir, appVersion: 'test', secrets: new MemorySecretStore() });
    core.close();
    expect(statSync(dataDir).mode & 0o777).toBe(0o700);
  });

  it('serves system.status over RPC and nothing outside the public API', async () => {
    const core = await createCore({ dataDir, appVersion: '9.9.9', secrets: new MemorySecretStore() });
    const [clientSide, coreSide] = createTransportPair();
    new RpcPeer(coreSide, core.handleRequest);
    const peer = new RpcPeer(clientSide, async () => null);
    const client = createClient(api, peer);

    const status = await client.call('system.status', {});
    expect(status.appVersion).toBe('9.9.9');
    expect(status.database).toMatchObject({ encrypted: true, cipher: 'sqlcipher' });

    await expect(peer.request('secrets.get', { name: 'db.key' })).rejects.toMatchObject({
      code: 'unknown_method',
    });
    core.close();
  });
});

describe('core stays headless', () => {
  it('imports nothing from Electron in core or protocol', () => {
    const offenders: string[] = [];
    const pattern = /from\s+['"]electron['"]|require\(\s*['"]electron['"]\s*\)|import\(\s*['"]electron['"]\s*\)/;
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|mts|mjs|js)$/.test(entry.name) && pattern.test(readFileSync(full, 'utf8'))) {
          offenders.push(full);
        }
      }
    };
    walk(join(__dirname, '..', 'src'));
    walk(join(__dirname, '..', '..', 'protocol', 'src'));
    expect(offenders).toEqual([]);
  });
});
