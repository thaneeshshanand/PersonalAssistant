// Takes a picture of every screen, in the light and the dark look:  npm run screens
//
// It launches the built app with the scripted test engine and stand-ins for
// Google and the model providers, on throwaway data, fills it with a little of
// everything, and saves the pictures to test-results/ui-<look>-<screen>.png.
// Nothing real is read or changed.
//
// To see how the screens hold up in a smaller window, give a size:
//   npm run screens -- 880x560     (pictures are then named ui-880x560-<look>-<screen>.png)

import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, type Page } from 'playwright-core';
import { at, CLIENT_ID, CLIENT_SECRET, startFakeGoogle } from '../../../packages/core/tests/fake-google';
import { startFakeProviders } from '../../../packages/core/tests/fake-providers';

const appDir = join(import.meta.dirname, '..');
const shots = join(appDir, '..', '..', 'test-results');
const SECTIONS = ['chat', 'today', 'todos', 'notes', 'reminders', 'calendar', 'birthdays', 'automations', 'activity', 'memory', 'permissions', 'settings'];
const LOOKS = [
  { name: 'whiteboard', colorScheme: 'light' },
  { name: 'chalkboard', colorScheme: 'dark' },
] as const;

// An optional window size, as WIDTHxHEIGHT.
const size = /^(\d{3,4})x(\d{3,4})$/.exec(process.argv[2] ?? '');
const prefix = size ? `ui-${size[0]}` : 'ui';

const pad = (value: number): string => String(value).padStart(2, '0');
const asDay = (date: Date): string => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const dayFromNow = (offset: number): Date => new Date(Date.now() + offset * 86_400_000);

async function main(): Promise<void> {
  const userData = mkdtempSync(join(tmpdir(), 'assistant-screens-'));
  const home = join(realpathSync(mkdtempSync(join(tmpdir(), 'assistant-screens-home-'))), 'home');
  mkdirSync(join(home, 'workspace'), { recursive: true });
  const pickFile = join(userData, 'next-pick.txt');
  const browserFile = join(userData, 'browser-url.txt');
  writeFileSync(pickFile, join(home, 'workspace'));
  mkdirSync(shots, { recursive: true });

  const google = await startFakeGoogle();
  const providers = await startFakeProviders();
  const app = await electron.launch({
    args: [appDir, '--use-mock-keychain'],
    cwd: appDir,
    env: {
      ...(process.env as Record<string, string>),
      ASSISTANT_USER_DATA: userData,
      ASSISTANT_ENGINE: 'fake',
      ASSISTANT_E2E_HOME: home,
      ASSISTANT_E2E_PICK_FILE: pickFile,
      ASSISTANT_E2E_NOTICES_FILE: join(userData, 'notices.jsonl'),
      ASSISTANT_E2E_CARD_FILE: join(userData, 'card.jsonl'),
      ASSISTANT_E2E_TICK_MS: '300',
      ASSISTANT_E2E_GOOGLE_URL: google.url,
      ASSISTANT_E2E_BROWSER_FILE: browserFile,
      ASSISTANT_E2E_PROVIDER_URL: providers.url,
    },
  });

  try {
    const page = await app.firstWindow();
    await page.locator('[data-testid="core-status"][data-phase="running"]').waitFor({ timeout: 30_000 });
    if (size) {
      await app.evaluate(
        ({ BrowserWindow }, [width, height]) => BrowserWindow.getAllWindows()[0]?.setContentSize(width, height),
        [Number(size[1]), Number(size[2])] as const,
      );
    }

    const goTo = (section: string): Promise<void> => page.locator(`nav [data-section="${section}"]`).click();
    const replies = page.locator('[data-testid="message"][data-role="assistant"]');
    const say = async (text: string): Promise<void> => {
      const before = await replies.count();
      await page.getByLabel('Message').fill(text);
      await page.getByRole('button', { name: 'Send' }).click();
      await replies.nth(before).waitFor({ timeout: 15_000 });
    };

    // A little of everything, asked for in the chat.
    const soon = dayFromNow(2);
    await say('add todo Renew passport');
    await say('add todo Send slides to Priya');
    await say(`birthday Maya Chen ${soon.getDate()}/${soon.getMonth() + 1}`);
    await say('birthday Dad 14/3');
    await say('remind 3600s Call mum');
    await say('remember I prefer meetings in the afternoon');
    await say('add note Grocery list: milk');
    await say('add note Ideas for the garden: raised beds');
    await say('show formatting');

    // Tick one todo off, so the list has both kinds.
    await goTo('todos');
    await page.getByTestId('todo-list').getByRole('listitem').filter({ hasText: 'Send slides' }).getByRole('checkbox').click();

    // One note on the todos, so both screens show the link.
    await goTo('notes');
    await page.getByTestId('note-list').getByRole('listitem').filter({ hasText: 'Grocery list' }).getByRole('button', { name: 'Add to todos' }).click();

    // A workspace and a shared folder, for the Permissions screen.
    await goTo('permissions');
    await page.getByTestId('folder-list').getByRole('button', { name: 'Choose folder…' }).first().click();
    await page.getByTestId('folder-list').getByText(join(home, 'workspace')).waitFor();

    // A calendar with something on it today and tomorrow.
    const today = asDay(new Date());
    google.add({ summary: 'Standup', ...at(today, '10:00', '10:30') });
    google.add({ summary: 'Design review', location: 'Room 4', ...at(today, '14:00', '15:00') });
    google.add({ summary: 'Dentist', location: 'High Street 4', ...at(asDay(dayFromNow(1)), '16:30', '17:15') });
    await goTo('settings');
    const setup = page.getByTestId('google-setup');
    await setup.getByLabel('Client ID').fill(CLIENT_ID);
    await setup.getByLabel('Client secret').fill(CLIENT_SECRET);
    await setup.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByTestId('google-waiting').waitFor();
    for (let attempt = 0; attempt < 100 && !existsSync(browserFile); attempt++) await page.waitForTimeout(100);
    await google.approve(readFileSync(browserFile, 'utf8'));
    await page.getByTestId('google-connected').waitFor({ timeout: 10_000 });
    await goTo('calendar');
    await page.getByTestId('agenda').waitFor({ timeout: 10_000 });

    // The briefing, and a scheduled task whose change waits in the inbox.
    await goTo('automations');
    const briefing = page.locator('[data-testid="task-card"][data-task="Daily briefing"]');
    await briefing.getByRole('button', { name: 'Run now' }).click();
    await briefing.locator('[data-testid="task-run"][data-status="complete"]').waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: 'New task' }).click();
    const form = page.getByTestId('task-form');
    await form.getByLabel('Name').fill('Weekly tidy');
    await form.getByLabel('What should the assistant do?').fill('add todo review the week');
    await form.getByLabel('Todos: add and change').check();
    for (const look of LOOKS) {
      await page.emulateMedia({ colorScheme: look.colorScheme });
      await page.screenshot({ path: join(shots, `${prefix}-${look.name}-task-form.png`) });
    }
    await form.getByRole('button', { name: 'Save' }).click();
    const tidy = page.locator('[data-testid="task-card"][data-task="Weekly tidy"]');
    await tidy.getByRole('button', { name: 'Run now' }).click();
    await page.getByTestId('inbox-card').waitFor({ timeout: 10_000 });

    // Listening switched on, so the chat shows its microphone.
    await goTo('settings');
    await page.getByTestId('listen-settings').getByRole('checkbox', { name: 'Listen in the app' }).check();
    // And the natural voice chosen, so Settings shows its voices.
    await page.getByTestId('voice-settings').getByRole('radio', { name: 'Natural voice' }).click();

    // The card a due reminder shows on top of other apps: a short one and one long enough to be cut.
    await goTo('chat');
    await say('remind 1s Start cooking');
    await say('remind 1s Call the plumber about the kitchen tap before they close at five, and ask about the boiler too');
    let card: Page | undefined;
    for (let attempt = 0; attempt < 100 && !card; attempt++) {
      await page.waitForTimeout(100);
      card = app.windows().find((window) => window.url().startsWith('app://card'));
    }
    if (!card) throw new Error('The reminder card did not appear.');
    await card.getByTestId('notice-card').nth(1).waitFor({ timeout: 10_000 });
    for (const look of LOOKS) {
      await card.emulateMedia({ colorScheme: look.colorScheme });
      // The buttons fade from one look to the other.
      await card.waitForTimeout(350);
      await card.screenshot({ path: join(shots, `${prefix}-${look.name}-reminder-card.png`) });
    }

    // Last, a request that stops to ask: the approval card stays on the Chat screen.
    await goTo('chat');
    await page.getByLabel('Message').fill('add event Lunch with Sam in 26h');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByTestId('approval-card').waitFor({ timeout: 10_000 });

    for (const look of LOOKS) {
      await page.emulateMedia({ colorScheme: look.colorScheme });
      for (const section of SECTIONS) {
        await goTo(section);
        await page.waitForTimeout(350);
        await capture(page, section, join(shots, `${prefix}-${look.name}-${section}`));
      }
      // A todo and a reminder with their edit fields open.
      for (const section of ['todos', 'reminders']) {
        await goTo(section);
        await page.getByRole('button', { name: 'Edit' }).first().click();
        await page.waitForTimeout(350);
        await page.screenshot({ path: join(shots, `${prefix}-${look.name}-${section}-edit.png`) });
        await page.getByRole('button', { name: 'Keep as it was' }).click();
      }
      // A note open for writing.
      await goTo('notes');
      await page.getByRole('button', { name: 'Open' }).first().click();
      await page.waitForTimeout(350);
      await page.screenshot({ path: join(shots, `${prefix}-${look.name}-notes-open.png`) });
      await page.getByRole('button', { name: 'Keep as it was' }).click();
    }
    console.log(`Pictures saved to ${shots}`);
  } finally {
    await app.close();
    await google.close();
    await providers.close();
    rmSync(userData, { recursive: true, force: true });
    rmSync(join(home, '..'), { recursive: true, force: true });
  }
}

/** One picture per screenful: the top of the screen, then further down until its end. */
async function capture(page: Page, section: string, base: string): Promise<void> {
  const scroller = section === 'chat' ? '[data-testid="chat-log"]' : 'main > div.overflow-y-auto';
  const scrollBy = (amount: number): Promise<boolean> =>
    page.evaluate(
      ([selector, by]) => {
        const element = (globalThis as unknown as { document: { querySelector(s: string): ScrollBox | null } }).document.querySelector(selector);
        if (!element) return false;
        const before = element.scrollTop;
        element.scrollTop = by === 0 ? 0 : before + element.clientHeight * by;
        return element.scrollTop !== before;
      },
      [scroller, amount] as const,
    );

  if (section !== 'chat') await scrollBy(0);
  await page.screenshot({ path: `${base}.png` });
  if (section === 'chat') return;
  for (let part = 2; part <= 6 && (await scrollBy(0.85)); part++) {
    await page.waitForTimeout(100);
    await page.screenshot({ path: `${base}-${part}.png` });
  }
}

interface ScrollBox {
  scrollTop: number;
  clientHeight: number;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
