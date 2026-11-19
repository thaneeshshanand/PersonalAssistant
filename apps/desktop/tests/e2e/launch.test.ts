import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Launches the built app for real. Run `npm run test:e2e`, which builds first.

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
const repoRoot = join(appDir, '..', '..');

let app: ElectronApplication;
let page: Page;
let userData: string;

beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'assistant-e2e-'));
  app = await electron.launch({
    // --use-mock-keychain keeps test runs out of the real login Keychain.
    args: [appDir, '--use-mock-keychain'],
    cwd: appDir,
    env: { ...(process.env as Record<string, string>), ASSISTANT_USER_DATA: userData },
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
    const card = page.getByTestId('system-card');
    await expect.poll(() => card.innerText()).toContain('Encrypted');
    expect(await card.innerText()).toContain('sqlcipher');

    const shots = join(repoRoot, 'test-results');
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, 'm0-settings.png') });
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
