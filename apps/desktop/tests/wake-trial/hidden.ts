// Step 1, question 5 of features/always-listening.md: does a hidden chat window
// still send a message and still read the reply, with the Mac's voices and with
// the natural voice?   npm run build, then:
//   npx tsx apps/desktop/tests/wake-trial/hidden.ts [minutes hidden before sending]
//
// Runs the built app with the scripted engine and throwaway data. You will hear
// two short replies.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron } from 'playwright-core';

const appDir = join(import.meta.dirname, '..', '..');
const minutes = Number(process.argv[2] ?? '0');

async function trial(scratch: string, voice: 'Mac voices' | 'Natural voice'): Promise<void> {
  const home = join(scratch, `home-${voice}`);
  execFileSync('mkdir', ['-p', home]);
  const app = await electron.launch({
    args: [appDir, '--use-mock-keychain'],
    cwd: appDir,
    env: {
      ...(process.env as Record<string, string>),
      ASSISTANT_USER_DATA: join(scratch, `data-${voice}`),
      ASSISTANT_ENGINE: 'fake',
      ASSISTANT_E2E_HOME: home,
    },
  });
  try {
    const page = await app.firstWindow();
    await page.locator('[data-testid="core-status"][data-phase="running"]').waitFor({ timeout: 30_000 });
    await page.getByRole('navigation').locator('[data-section="settings"]').click();
    const settings = page.getByTestId('voice-settings');
    await settings.getByRole('checkbox', { name: 'Speak replies' }).check();
    await settings.getByRole('radio', { name: voice }).click();
    await settings.getByRole('radio', { name: voice, checked: true }).waitFor();
    await page.getByRole('navigation').locator('[data-section="chat"]').click();
    // Closing the window hides it; the app goes on in the menu bar.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.isVisible())?.close());
    const hidden = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every((w) => !w.isVisible()));
    console.log(`${voice}: window hidden: ${hidden}`);
    if (minutes > 0) await page.waitForTimeout(minutes * 60_000);
    // Watch the page for speech, and the speaking window for sound.
    await page.evaluate(`(() => {
      globalThis.__spoke = false;
      const speak = speechSynthesis.speak.bind(speechSynthesis);
      speechSynthesis.speak = (u) => { globalThis.__spoke = true; return speak(u); };
    })()`);
    const sent = Date.now();
    // What the page's own send does, without a click: the box and Enter.
    await page.getByLabel('Message').fill('add todo buy milk');
    await page.getByLabel('Message').press('Enter');
    const reply = page.locator('[data-testid="message"][data-role="assistant"]').last();
    await reply.waitFor({ state: 'attached', timeout: 20_000 });
    const replied = Date.now() - sent;
    await page.waitForFunction(() => document.querySelector('[data-testid="message"][data-role="assistant"]')?.textContent?.includes('milk'), null, { timeout: 20_000 });
    let started = -1;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const macSpeaking = (await page.evaluate('globalThis.__spoke && speechSynthesis.speaking')) as boolean;
      const speakWindow = app.windows().find((w) => w.url().startsWith('app://speak'));
      const modelSpeaking = speakWindow
        ? ((await speakWindow.evaluate('typeof AudioContext !== "undefined"').catch(() => false)) as boolean) &&
          (await page.getByRole('button', { name: 'Stop speaking' }).count()) > 0
        : false;
      if (macSpeaking || modelSpeaking) {
        started = Date.now() - sent;
        break;
      }
      await page.waitForTimeout(100);
    }
    const stillHidden = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every((w) => !w.isVisible()));
    console.log(`${voice}: reply after ${replied} ms, speaking ${started >= 0 ? `after ${started} ms` : 'never'}, window still hidden: ${stillHidden}`);
    if (started >= 0) await page.getByRole('button', { name: 'Stop speaking' }).waitFor({ state: 'detached', timeout: 60_000 }).catch(() => undefined);
  } finally {
    await app.close();
  }
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'assistant-hidden-')));
(async () => {
  await trial(scratch, 'Mac voices');
  await trial(scratch, 'Natural voice');
})()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => rmSync(scratch, { recursive: true, force: true }));
