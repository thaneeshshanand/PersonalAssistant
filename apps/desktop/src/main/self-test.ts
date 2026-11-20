import { readFileSync, statSync } from 'node:fs';
import { app, type BrowserWindow } from 'electron';
import { api, createClient, events } from '@assistant/protocol';
import type { CoreProcess } from './core-process';

/**
 * `--self-test` checks a built app from the command line: it starts the core,
 * opens the window without showing it, runs a fixed list of checks, prints the
 * result and quits. It is how an installed build is verified, since a build
 * with its protections switched on cannot be driven by the test tools.
 *
 * It only ever runs against a data folder named with --user-data-dir, never
 * the real one, so it cannot touch anything of the user's.
 */

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

export interface SelfTestOptions {
  /** Also ask the model one short question. This uses the Claude subscription. */
  live: boolean;
  core: CoreProcess;
  userData: string;
  secretsFile: string;
  /** Opens the app window without showing it. */
  openHiddenWindow(): BrowserWindow;
}

const LIVE_TIMEOUT_MS = 120_000;

// Runs inside the page. It reports what the page can see and reach.
const PAGE_PROBE = `(async () => {
  const deadline = Date.now() + 15000;
  while (!document.querySelector('[data-section]') && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const status = await window.assistant.request('system.status', {});
  const secret = await window.assistant.request('secrets.get', { name: 'db.key' });
  return {
    url: location.href,
    sections: document.querySelectorAll('[data-section]').length,
    styled: getComputedStyle(document.body).margin === '0px' && document.styleSheets.length > 0,
    statusOk: status.ok === true,
    secretsRefused: secret.ok === false,
    nodeAccess: typeof require !== 'undefined' || typeof process !== 'undefined',
  };
})()`;

interface PageReport {
  url: string;
  sections: number;
  styled: boolean;
  statusOk: boolean;
  secretsRefused: boolean;
  nodeAccess: boolean;
}

export async function runSelfTest(options: SelfTestOptions): Promise<number> {
  const checks: Check[] = [];
  const check = async (name: string, run: () => Promise<{ ok: boolean; detail: string }>): Promise<void> => {
    try {
      checks.push({ name, ...(await run()) });
    } catch (error) {
      checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  };
  const core = createClient(api, options.core.peer);

  await check('core starts with an encrypted database', async () => {
    const status = await options.core.ready;
    return {
      ok: status.database.encrypted,
      detail: `${status.database.cipher}, schema ${status.database.schemaVersion}, Node ${status.runtime.node}`,
    };
  });

  await check('real engine, whatever the environment says', async () => {
    const status = await options.core.ready;
    return { ok: !app.isPackaged || status.agent.engine !== 'fake', detail: `engine: ${status.agent.engine}` };
  });

  await check('secrets are stored as ciphertext, readable by the owner only', async () => {
    const mode = statSync(options.secretsFile).mode & 0o777;
    const stored = JSON.parse(readFileSync(options.secretsFile, 'utf8')) as Record<string, string>;
    const key = Buffer.from(stored['db.key'] ?? '', 'base64');
    // The database key itself is 64 hexadecimal characters; what is stored must not be.
    const sealed = key.length > 0 && !/^[0-9a-f]{64}$/.test(key.toString('latin1'));
    return { ok: mode === 0o600 && sealed, detail: `mode ${mode.toString(8)}, key sealed: ${sealed}` };
  });

  await check('file access is off until switched on', async () => {
    const { capabilities } = await core.call('permissions.list', {});
    const files = capabilities.filter((capability) => capability.id.startsWith('files.'));
    return {
      ok: files.length === 3 && files.every((capability) => capability.state === 'off'),
      detail: files.map((capability) => `${capability.id}: ${capability.state}`).join(', '),
    };
  });

  await check('other model providers are off and sent nothing private until a key is saved', async () => {
    const { providers } = await core.call('providers.list', {});
    const keyed = providers.filter((provider) => provider.kind === 'api-key');
    const scripted = providers.filter((provider) => provider.kind === 'test');
    return {
      ok:
        keyed.length === 3 &&
        keyed.every((provider) => !provider.enabled && !provider.privateContent && !provider.hasKey) &&
        (!app.isPackaged || scripted.length === 0),
      detail: providers.map((provider) => `${provider.id}: ${provider.enabled ? 'on' : 'off'}`).join(', '),
    };
  });

  await check('database reads and writes', async () => {
    const added = await core.call('memory.add', { content: 'Self-test note', category: 'other' });
    const listed = (await core.call('memory.list', {})).items.some((item) => item.id === added.id);
    await core.call('memory.delete', { id: added.id });
    const gone = !(await core.call('memory.list', {})).items.some((item) => item.id === added.id);
    return { ok: listed && gone, detail: `added: ${listed}, erased: ${gone}` };
  });

  await check('activity log verifies', async () => {
    const result = await core.call('activity.verify', {});
    return { ok: result.ok && result.checked > 0, detail: `${result.checked} entries checked` };
  });

  await check('window loads, locked down', async () => {
    const window = options.openHiddenWindow();
    const blocked: string[] = [];
    window.webContents.on('console-message', (details) => {
      const message = (details as { message?: unknown }).message;
      if (typeof message === 'string' && message.includes('Content Security Policy')) blocked.push(message);
    });
    const page = (await window.webContents.executeJavaScript(PAGE_PROBE)) as PageReport;
    return {
      ok:
        page.sections > 0 &&
        page.styled &&
        page.statusOk &&
        page.secretsRefused &&
        !page.nodeAccess &&
        blocked.length === 0,
      detail: `${page.url}, ${page.sections} sections, styled: ${page.styled}, API: ${page.statusOk}, secrets refused: ${page.secretsRefused}, Node access: ${page.nodeAccess}, blocked by policy: ${blocked.length}`,
    };
  });

  if (options.live) {
    await check('the model answers through the bundled engine', async () => {
      const reply = await askModel(options.core, 'Reply with the single word: ready');
      return { ok: reply.status === 'complete' && reply.text.trim().length > 0, detail: `${reply.model ?? 'unknown model'}: ${reply.text.trim().slice(0, 80)}` };
    });
  }

  const ok = checks.every((item) => item.ok);
  console.log(
    JSON.stringify(
      {
        selfTest: ok ? 'passed' : 'failed',
        packaged: app.isPackaged,
        version: app.getVersion(),
        electron: process.versions.electron,
        userData: options.userData,
        checks,
      },
      null,
      2,
    ),
  );
  return ok ? 0 : 1;
}

/** Sends one message and waits for the finished reply. */
function askModel(core: CoreProcess, text: string): Promise<{ status: string; text: string; model: string | null }> {
  const client = createClient(api, core.peer);
  return new Promise((resolve, reject) => {
    let turnId: string | null = null;
    const timer = setTimeout(() => reject(new Error('No reply in time.')), LIVE_TIMEOUT_MS);
    core.peer.onEvent((topic, payload) => {
      if (topic !== 'chat.event') return;
      const event = events['chat.event'].safeParse(payload);
      if (!event.success || event.data.type !== 'turn_finished') return;
      if (turnId !== null && event.data.turnId !== turnId) return;
      clearTimeout(timer);
      resolve(event.data.message);
    });
    client
      .call('chat.send', { text })
      .then((sent) => {
        turnId = sent.turnId;
      })
      .catch((error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      });
  });
}
