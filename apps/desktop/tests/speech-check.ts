// Checks the real speech model in the built app:  npm run speech:check
//
// Local only, not on GitHub: it needs the model (npm run speech:model), the
// Mac's own voices and its graphics chip. It makes a recording with a Mac
// voice, plays it to the app through Chromium's stand-in microphone, switches
// on Listen in the app, presses the microphone and compares what lands in the
// message box with what was said. Throwaway data; nothing real is touched.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron } from 'playwright-core';

const appDir = join(import.meta.dirname, '..');
const SENTENCES = [
  'Remind me to call Priya on Thursday at half past three.',
  'Add a todo to buy a gift card before Saturday at noon.',
];

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

async function main(): Promise<number> {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'assistant-speech-check-')));
  const home = join(scratch, 'home');
  execFileSync('mkdir', ['-p', home]);
  // One second of quiet, the sentences with pauses, then a long quiet so the last one ends.
  const wav = join(scratch, 'words.wav');
  const joined = join(scratch, 'joined.aiff');
  execFileSync('say', ['-v', 'Samantha', '-o', joined, `[[slnc 1000]] ${SENTENCES.join(' [[slnc 2500]] ')} [[slnc 4000]]`]);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', joined, wav]);

  const app = await electron.launch({
    args: [
      appDir,
      '--use-mock-keychain',
      '--use-fake-device-for-media-stream',
      // The app lets Chromium's audio service read this file (main/index.ts).
      `--use-file-for-fake-audio-capture=${wav}`,
    ],
    cwd: appDir,
    env: {
      ...(process.env as Record<string, string>),
      ASSISTANT_USER_DATA: join(scratch, 'data'),
      ASSISTANT_ENGINE: 'fake',
      ASSISTANT_E2E_HOME: home,
    },
  });
  let failed = true;
  try {
    const page = await app.firstWindow();
    await page.locator('[data-testid="core-status"][data-phase="running"]').waitFor({ timeout: 30_000 });
    await page.getByRole('navigation').locator('[data-section="settings"]').click();
    await page.getByTestId('listen-settings').getByRole('checkbox', { name: 'Listen in the app' }).check();
    await page.getByRole('navigation').locator('[data-section="chat"]').click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.isVisible())?.focus());
    const started = Date.now();
    await page.getByTestId('listen-button').click();
    const box = page.getByLabel('Message');
    const expected = words(SENTENCES.join(' '));
    const status = page.getByTestId('listening-status');
    let heard: string[] = [];
    let stoppedEarly = false;
    await status.waitFor({ timeout: 10_000 });
    while (Date.now() - started < 60_000) {
      heard = words(await box.inputValue());
      if (heard.length >= expected.length - 1) break;
      // Listening stops when the window is left, as it should.
      if (!(await status.isVisible())) {
        stoppedEarly = true;
        break;
      }
      await page.waitForTimeout(250);
    }
    if (stoppedEarly) {
      console.log('Listening stopped early: the window lost focus. Run the check again without using the Mac meanwhile.');
    }
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (!stoppedEarly) await page.getByTestId('listen-button').click();
    const missing = expected.filter((word) => !heard.includes(word));
    const score = 1 - missing.length / expected.length;
    console.log(`heard in ${seconds} s: ${await box.inputValue()}`);
    console.log(`${Math.round(score * 100)}% of the words were heard${missing.length ? `; missing: ${missing.join(', ')}` : ''}`);
    failed = score < 0.85;
  } finally {
    await app.close();
    rmSync(scratch, { recursive: true, force: true });
  }
  console.log(failed ? 'FAIL' : 'ok');
  return failed ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
