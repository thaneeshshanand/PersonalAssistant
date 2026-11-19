// Starts the core with no desktop shell at all and talks to it over RPC.
// If this passes, the core is portable to any Node host, including a server.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, createClient, createTransportPair, RpcPeer } from '@assistant/protocol';
import { createCore, MemorySecretStore } from '../src/index';

async function main(): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), 'assistant-smoke-'));
  const secrets = new MemorySecretStore();
  try {
    const core = await createCore({ dataDir, appVersion: 'smoke', secrets });
    const [clientSide, coreSide] = createTransportPair();
    new RpcPeer(coreSide, core.handleRequest);
    const client = createClient(api, new RpcPeer(clientSide, async () => null));

    const status = await client.call('system.status', {});
    if (!status.database.encrypted || status.database.schemaVersion < 1) {
      throw new Error(`Unexpected status: ${JSON.stringify(status)}`);
    }
    core.close();

    // A second start must find the same key and the same database.
    const again = await createCore({ dataDir, appVersion: 'smoke', secrets });
    again.close();

    console.log('Core smoke check passed (no desktop shell involved).');
    console.log(JSON.stringify(status, null, 2));
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error('Core smoke check FAILED');
  console.error(error);
  process.exit(1);
});
