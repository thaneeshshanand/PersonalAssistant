import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, createClient, createTransportPair, RpcPeer } from '@assistant/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCore, MemorySecretStore, MissingDatabaseKeyError } from '../src';
import { openDatabase } from '../src/db/client';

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

describe('activity log across restarts', () => {
  it('reports entries removed from the end while the app was closed', async () => {
    const secrets = new MemorySecretStore();
    const first = await createCore({ dataDir, appVersion: 'test', secrets });
    for (const paused of [true, false, true, false]) await first.handleRequest('agent.setPaused', { paused });
    const before = (await first.handleRequest('activity.verify', {})) as { ok: boolean; checked: number };
    expect(before.ok).toBe(true);
    first.close();
    expect(await secrets.get('audit.head')).toContain(`"seq":${before.checked}`);

    // Someone with the database key removes the last two entries and resets the counter.
    const sqlite = openDatabase({ path: join(dataDir, 'assistant.db'), keyHex: (await secrets.get('db.key'))! });
    sqlite.prepare('DELETE FROM audit_log WHERE seq > ?').run(before.checked - 2);
    sqlite.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'audit_log'").run(before.checked - 2);
    sqlite.close();

    const second = await createCore({ dataDir, appVersion: 'test', secrets });
    expect(await second.handleRequest('activity.verify', {})).toMatchObject({
      ok: false,
      brokenAtSeq: null,
      missingAfterSeq: before.checked - 2,
    });
    second.close();
  });

  it('verifies cleanly across an ordinary restart', async () => {
    const secrets = new MemorySecretStore();
    const first = await createCore({ dataDir, appVersion: 'test', secrets });
    await first.handleRequest('agent.setPaused', { paused: true });
    first.close();

    const second = await createCore({ dataDir, appVersion: 'test', secrets });
    await second.handleRequest('agent.setPaused', { paused: false });
    expect(await second.handleRequest('activity.verify', {})).toMatchObject({ ok: true, missingAfterSeq: null });
    second.close();
  });
});

describe('the daily briefing across restarts', () => {
  it('stays deleted once the user deleted it, until they restore it', async () => {
    type Tasks = { tasks: Array<{ id: string; kind: string }> };
    const secrets = new MemorySecretStore();
    const first = await createCore({ dataDir, appVersion: 'test', secrets });
    const [briefing] = ((await first.handleRequest('tasks.list', {})) as Tasks).tasks;
    expect(briefing).toMatchObject({ kind: 'briefing' });
    await first.handleRequest('tasks.delete', { id: briefing!.id });
    first.close();

    const second = await createCore({ dataDir, appVersion: 'test', secrets });
    expect(((await second.handleRequest('tasks.list', {})) as Tasks).tasks).toEqual([]);
    await second.handleRequest('tasks.restoreBriefing', {});
    expect(((await second.handleRequest('tasks.list', {})) as Tasks).tasks).toMatchObject([{ id: briefing!.id }]);
    second.close();
  });
});

describe('claude sign-in', () => {
  const token = 'sk-ant-oat01-' + 'x'.repeat(40);

  it('saves a token without ever handing it back, and removes it again', async () => {
    const secrets = new MemorySecretStore();
    const core = await createCore({ dataDir, appVersion: 'test', secrets });

    expect(await core.handleRequest('claude.auth.get', {})).toEqual({ mode: 'login' });
    const saved = await core.handleRequest('claude.auth.setToken', { token });
    expect(saved).toEqual({ mode: 'token' });
    expect(await secrets.get('claude.oauth-token')).toBe(token);
    expect(JSON.stringify(await core.handleRequest('claude.auth.get', {}))).not.toContain(token);

    // The change is on record, the token itself is not.
    const { entries } = (await core.handleRequest('activity.list', { limit: 10 })) as {
      entries: Array<{ kind: string; data: unknown }>;
    };
    expect(entries[0]).toMatchObject({ kind: 'claude.auth', data: { mode: 'token' } });
    expect(JSON.stringify(entries)).not.toContain(token);

    expect(await core.handleRequest('claude.auth.clearToken', {})).toEqual({ mode: 'login' });
    expect(await secrets.get('claude.oauth-token')).toBeNull();
    core.close();
  });

  it('turns away anything that is not shaped like a token', async () => {
    const core = await createCore({ dataDir, appVersion: 'test', secrets: new MemorySecretStore() });
    for (const bad of ['short', `two words ${'x'.repeat(30)}`, 'x'.repeat(5000)]) {
      await expect(core.handleRequest('claude.auth.setToken', { token: bad })).rejects.toMatchObject({
        code: 'invalid_params',
      });
    }
    expect(await core.handleRequest('claude.auth.get', {})).toEqual({ mode: 'login' });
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
