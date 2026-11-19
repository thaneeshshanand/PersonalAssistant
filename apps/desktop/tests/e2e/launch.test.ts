import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Launches the built app for real, with the scripted test engine standing in
// for a model. Run `npm run test:e2e`, which builds first.

interface Bridge {
  request(method: string, params: unknown): Promise<unknown>;
}
type Reply = { ok: boolean; error?: { code: string } };

// Callbacks passed to page.evaluate run inside the app window. This file is
// type-checked as Node code, so the few browser globals used are declared here.
interface PageGlobals {
  assistant: Bridge;
  location: { href: string };
  open(url: string): unknown;
}

const appDir = join(__dirname, '..', '..');
const shots = join(appDir, '..', '..', 'test-results');

let app: ElectronApplication;
let page: Page;
let userData: string;

const goTo = (section: string): Promise<void> =>
  page.getByRole('navigation').getByRole('button', { name: section, exact: true }).click();

const send = async (text: string): Promise<void> => {
  await page.getByLabel('Message').fill(text);
  await page.getByRole('button', { name: 'Send' }).click();
};

beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'assistant-e2e-'));
  mkdirSync(shots, { recursive: true });
  app = await electron.launch({
    // --use-mock-keychain keeps test runs out of the real login Keychain.
    args: [appDir, '--use-mock-keychain'],
    cwd: appDir,
    env: {
      ...(process.env as Record<string, string>),
      ASSISTANT_USER_DATA: userData,
      ASSISTANT_ENGINE: 'fake',
    },
  });
  page = await app.firstWindow();
  await page.locator('[data-testid="core-status"][data-phase="running"]').waitFor({ timeout: 30_000 });
});

afterAll(async () => {
  await app?.close();
  rmSync(userData, { recursive: true, force: true });
});

describe('desktop shell', () => {
  it('starts the core and reports an encrypted database', async () => {
    await goTo('Settings');
    const card = page.getByTestId('system-card');
    await expect.poll(() => card.innerText()).toContain('Encrypted');
    expect(await card.innerText()).toContain('sqlcipher');
  });

  it('writes an unreadable database file', () => {
    const header = readFileSync(join(userData, 'core', 'assistant.db')).subarray(0, 15);
    expect(header.toString('latin1')).not.toBe('SQLite format 3');
  });

  it('stores the database key only as ciphertext', () => {
    const stored = JSON.parse(readFileSync(join(userData, 'secrets.enc.json'), 'utf8')) as Record<
      string,
      string
    >;
    const blob = Buffer.from(stored['db.key'] ?? '', 'base64');
    expect(blob.length).toBeGreaterThan(0);
    expect(blob.toString('latin1')).not.toMatch(/^[0-9a-f]{64}$/);
  });

  it('gives the page no Node or Electron access', async () => {
    const surface = await page.evaluate(() => {
      const globals = globalThis as Record<string, unknown>;
      return {
        require: typeof globals['require'],
        process: typeof globals['process'],
        bridge: Object.keys(globals['assistant'] as object).sort(),
      };
    });
    expect(surface).toEqual({ require: 'undefined', process: 'undefined', bridge: ['onEvent', 'request'] });
  });

  it('refuses requests for anything outside the public API', async () => {
    const reply = await page.evaluate(async () => {
      const bridge = (globalThis as unknown as PageGlobals).assistant;
      return (await bridge.request('secrets.get', { name: 'db.key' })) as Reply;
    });
    expect(reply.ok).toBe(false);
    expect(reply.error?.code).toBe('unknown_method');
  });

  it('serves pages with a strict content security policy', async () => {
    // Provoke a violation with an inline script; the violation event carries
    // the policy in force, and the script itself must not have run.
    const result = (await page.evaluate(`new Promise((resolve) => {
      document.addEventListener('securitypolicyviolation', (event) => {
        let evalOutcome = 'ran';
        try { (0, eval)('1 + 1'); } catch { evalOutcome = 'blocked'; }
        resolve({
          policy: event.originalPolicy,
          inlineRan: globalThis.__inlineRan === true,
          evalOutcome,
        });
      }, { once: true });
      const script = document.createElement('script');
      script.textContent = 'globalThis.__inlineRan = true';
      document.head.appendChild(script);
    })`)) as { policy: string; inlineRan: boolean; evalOutcome: string };

    expect(result.inlineRan).toBe(false);
    expect(result.evalOutcome).toBe('blocked');
    expect(result.policy).toContain("default-src 'none'");
    expect(result.policy).toContain("connect-src 'none'");
    expect(result.policy).not.toContain("script-src 'self' 'unsafe-inline'");
  });

  it('blocks network requests to anywhere else', async () => {
    const outcome = await page.evaluate(() =>
      fetch('https://example.com/').then(
        () => 'reached',
        () => 'blocked',
      ),
    );
    expect(outcome).toBe('blocked');
  });

  it('refuses to open new windows', async () => {
    const opened = await page.evaluate(
      () => (globalThis as unknown as PageGlobals).open('https://example.com/') !== null,
    );
    expect(opened).toBe(false);
    expect(app.windows()).toHaveLength(1);
  });
});

describe('assistant', () => {
  it('carries out a request and shows what it did', async () => {
    await goTo('Chat');
    await send('add todo buy milk');

    const reply = page.locator('[data-testid="message"][data-role="assistant"]').last();
    await expect.poll(() => reply.innerText(), { timeout: 10_000 }).toContain('Added "buy milk" to your list.');
    expect(await reply.locator('[data-testid="tool-chip"]').getAttribute('data-outcome')).toBe('executed');
    expect(await reply.innerText()).toContain('Add todo "buy milk"');
    expect(await reply.innerText()).toContain('Test engine');
  });

  it('lists the todo and lets the user tick it off directly', async () => {
    await goTo('Todos');
    const row = page.getByTestId('todo-list').getByRole('listitem').filter({ hasText: 'buy milk' });
    await row.waitFor();
    // The tick is applied by the core and the row then moves to the Done group.
    await row.getByRole('checkbox').click();
    await page.getByRole('heading', { name: 'Done (1)' }).waitFor();
  });

  it('stops a bulk change and asks before going further', async () => {
    await goTo('Chat');
    await send('add 7 todos');

    const card = page.getByTestId('approval-card').first();
    await card.waitFor({ timeout: 10_000 });
    const text = await card.innerText();
    expect(text).toContain('Add todo "Item 6"');
    expect(text).toContain('More than 5 changes in one request.');
    expect(text).toContain('Medium risk');
    await page.screenshot({ path: join(shots, 'm1-approval.png') });

    // Decline the sixth and then the seventh.
    await card.getByRole('button', { name: 'Deny' }).click();
    await page.getByTestId('approval-card').filter({ hasText: 'Item 7' }).getByRole('button', { name: 'Deny' }).click();

    const reply = page.locator('[data-testid="message"][data-role="assistant"]').last();
    await expect.poll(() => reply.innerText(), { timeout: 10_000 }).toContain('Added 5 of 7 todos.');
    expect(await reply.locator('[data-testid="tool-chip"][data-outcome="denied"]').count()).toBe(2);
    expect(await page.getByTestId('approval-card').count()).toBe(0);
    await page.screenshot({ path: join(shots, 'm1-chat.png') });
  });

  it('records every action, including the refused ones, in a log that verifies', async () => {
    await goTo('Activity');
    const list = page.getByTestId('activity-list');
    await list.waitFor();
    expect(await list.getByText('Blocked').count()).toBe(2);
    expect(await list.getByText('Allowed').count()).toBe(6);
    expect(await list.innerText()).toContain('The user declined this action.');

    await page.getByRole('button', { name: 'Verify log' }).click();
    await expect.poll(() => page.getByTestId('verification').innerText()).toContain('Log is intact');
    await page.screenshot({ path: join(shots, 'm1-activity.png') });
  });

  it('pauses: nothing can be sent until the assistant is resumed', async () => {
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.locator('[data-testid="core-status"][data-paused="true"]').waitFor();

    await goTo('Chat');
    expect(await page.getByLabel('Message').isDisabled()).toBe(true);
    const reply = await page.evaluate(async () => {
      const bridge = (globalThis as unknown as PageGlobals).assistant;
      return (await bridge.request('chat.send', { text: 'add todo sneaky' })) as Reply;
    });
    expect(reply.error?.code).toBe('paused');

    await page.getByRole('button', { name: 'Resume', exact: true }).click();
    await page.locator('[data-testid="core-status"][data-paused="false"]').waitFor();
    expect(await page.getByLabel('Message').isDisabled()).toBe(false);
  });
});

// Kept last: once a navigation has been attempted and refused, the test driver
// keeps waiting for it to finish and can no longer click anything.
describe('navigation lock', () => {
  it('refuses to navigate away from the app', async () => {
    const before = page.url();
    await page.evaluate(() => {
      (globalThis as unknown as PageGlobals).location.href = 'https://example.com/';
    });
    await page.waitForTimeout(500);
    expect(page.url()).toBe(before);
    expect(before.startsWith('app://assistant/')).toBe(true);
  });
});
