// Entry point of the core's own process on the desktop. It adapts the
// parent-process message port to the core's transport and backs the core's
// ports with calls to the main process. The core package itself knows nothing
// about any of this.

import { createCore, endpointsAt, FakeEngine, type Core, type SecretStore } from '@assistant/core';
import { createClient, hostPorts, RpcPeer, type RpcHandler, type Transport } from '@assistant/protocol';

const parentPort = process.parentPort;

const transport: Transport = {
  send: (message) => parentPort.postMessage(message),
  onMessage: (listener) => parentPort.on('message', (event) => listener(event.data)),
};

let resolveCore!: (core: Core) => void;
let rejectCore!: (reason: Error) => void;
const coreReady = new Promise<Core>((resolve, reject) => {
  resolveCore = resolve;
  rejectCore = reject;
});
coreReady.catch(() => {});

// Requests that arrive during startup wait for the core rather than failing.
const handleRequest: RpcHandler = async (method, params) =>
  (await coreReady).handleRequest(method, params);

const peer = new RpcPeer(transport, handleRequest, {
  onInternalError: (error, context) => console.error(context, error),
});
const host = createClient(hostPorts, peer);

// The Keychain may first ask for your login password (after each rebuild of
// an ad hoc signed app), so a secret can take as long as a person does, like
// the folder dialog below.
const KEYCHAIN_TIMEOUT_MS = 10 * 60_000;
const secrets: SecretStore = {
  get: (name) => host.call('secrets.get', { name }, { timeoutMs: KEYCHAIN_TIMEOUT_MS }),
  set: async (name, value) => {
    await host.call('secrets.set', { name, value }, { timeoutMs: KEYCHAIN_TIMEOUT_MS });
  },
  delete: async (name) => {
    await host.call('secrets.delete', { name }, { timeoutMs: KEYCHAIN_TIMEOUT_MS });
  },
};

async function main(): Promise<void> {
  const config = await host.call('host.config', {});
  const core = await createCore({
    dataDir: config.dataDir,
    appVersion: config.appVersion,
    secrets,
    protectedDirs: config.protectedDirs,
    ...(config.home === null ? {} : { home: config.home }),
    ...(config.schedulerIntervalMs === null ? {} : { schedulerIntervalMs: config.schedulerIntervalMs }),
    ...(config.claudeExecutable === null ? {} : { claudeExecutable: config.claudeExecutable }),
    ...(config.googleBaseUrl === null ? {} : { googleEndpoints: endpointsAt(config.googleBaseUrl) }),
    ...(config.providerBaseUrl === null
      ? {}
      : {
          providerEndpoints: {
            anthropic: `${config.providerBaseUrl}/anthropic/v1`,
            openai: `${config.providerBaseUrl}/openai/v1`,
            google: `${config.providerBaseUrl}/google/v1beta`,
          },
          // A stand-in answers at once or not at all; waiting to retry only slows the tests.
          providerRetries: 0,
        }),
    browser: {
      open: async (url) => {
        await host.call('browser.open', { url });
      },
    },
    // The user may take a while in the folder dialog.
    folderPicker: { pick: (request) => host.call('folders.pick', request, { timeoutMs: 10 * 60_000 }) },
    fileTrash: {
      trash: async (path) => {
        await host.call('files.trash', { path });
      },
    },
    notifier: {
      show: async (notice) => {
        await host.call('notifications.show', notice);
      },
    },
    emit: (topic, payload) => peer.emit(topic, payload),
    ...(config.engine === 'fake' ? { engine: new FakeEngine() } : {}),
  });
  resolveCore(core);
  peer.emit('core.ready', core.status());
}

main().catch((error: unknown) => {
  console.error('Core failed to start:', error);
  const message = error instanceof Error ? error.message : 'Unknown error';
  rejectCore(new Error(message));
  peer.emit('core.failed', { message });
  setTimeout(() => process.exit(1), 100);
});
