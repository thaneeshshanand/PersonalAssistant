import { eq } from 'drizzle-orm';
import type { BackgroundSettings, Birthday, Reminder } from '@assistant/protocol';
import type { TaskService } from '../agent/tasks';
import { schema, type Db } from '../db/drizzle';
import type { Clock, Notifier } from '../ports';
import type { InboxStore } from '../security/inbox';
import type { BirthdayStore } from '../stores/birthdays';
import type { ReminderStore } from '../stores/reminders';

const BIRTHDAY_NOTICES_KEY = 'background.birthdayNotices';
/** Birthday notices wait until this hour, so nobody is woken at midnight. */
const BIRTHDAY_NOTICE_HOUR = 8;
/** A reminder this late says when it was due. */
const LATE_MS = 10 * 60_000;
/** After a long absence, at most this many reminders are announced one by one. */
const MAX_REMINDERS_PER_TICK = 20;
/** The longest wait a timer can be given; a reminder further off is found by the regular look first. */
const LONGEST_TIMER_MS = 2 ** 31 - 1;
const PAST_DUE_RETRY_MS = 1000;

export interface SchedulerDeps {
  db: Db;
  clock: Clock;
  reminders: ReminderStore;
  birthdays: BirthdayStore;
  tasks: TaskService;
  inbox: InboxStore;
  notifier: Notifier;
  onInternalError(error: unknown, context: string): void;
}

/**
 * The clockwork: fires reminders, announces birthdays and starts scheduled
 * tasks. Everything is driven by `tick`, which looks at what is due now, so a
 * tick after the computer wakes catches up on whatever was missed.
 *
 * The regular look is every half minute, which alone would let a reminder
 * come up to half a minute late. So while it runs, a second timer is kept for
 * the moment the next reminder is due (D-123).
 *
 * Reminders and birthday notices are the user's own and involve no model, so
 * they keep working while the assistant is paused. Scheduled tasks do not.
 */
export class Scheduler {
  readonly #deps: SchedulerDeps;
  #timer: ReturnType<typeof setInterval> | null = null;
  /** Set for the moment the next reminder is due. */
  #alarm: ReturnType<typeof setTimeout> | null = null;
  #ticking: Promise<void> | null = null;
  /** Set at shutdown: nothing further may touch the database. */
  #stopped = false;

  constructor(deps: SchedulerDeps) {
    this.#deps = deps;
  }

  start(intervalMs: number): void {
    if (this.#timer !== null) return;
    this.#timer = setInterval(() => void this.tick(), intervalMs);
    // The process may exit even while the timer is pending.
    this.#timer.unref?.();
    void this.tick();
  }

  /**
   * Sets the timer for the next reminder again. Called after every pass and
   * whenever a reminder is set, changed, snoozed or cancelled. Does nothing
   * unless the scheduler is running on its own timer.
   */
  rearm(): void {
    if (this.#alarm !== null) clearTimeout(this.#alarm);
    this.#alarm = null;
    if (this.#stopped || this.#timer === null) return;
    let next: Date | null;
    try {
      next = this.#deps.reminders.nextDue();
    } catch (error) {
      this.#deps.onInternalError(error, 'Scheduler could not find the next reminder');
      return;
    }
    if (next === null) return;
    const left = next.getTime() - this.#deps.clock.now().getTime();
    // One already due is taken by the pass this starts; if that pass could not
    // take it, the next try is a second away, never at once.
    const wait = left <= 0 ? PAST_DUE_RETRY_MS : Math.min(left, LONGEST_TIMER_MS);
    this.#alarm = setTimeout(() => {
      this.#alarm = null;
      void this.tick();
    }, wait);
    this.#alarm.unref?.();
  }

  /** Stops for good. A pass already under way finishes its current step and goes no further. */
  stop(): void {
    this.#stopped = true;
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    if (this.#alarm !== null) clearTimeout(this.#alarm);
    this.#alarm = null;
  }

  /** Does everything that is due. Overlapping calls share one pass. */
  tick(): Promise<void> {
    if (this.#stopped) return Promise.resolve();
    this.#ticking ??= this.#run().finally(() => {
      this.#ticking = null;
      this.rearm();
    });
    return this.#ticking;
  }

  settings(): BackgroundSettings {
    const row = this.#deps.db
      .select({ value: schema.settings.value })
      .from(schema.settings)
      .where(eq(schema.settings.key, BIRTHDAY_NOTICES_KEY))
      .get();
    return { birthdayNotices: row?.value !== 'false' };
  }

  saveSettings(settings: BackgroundSettings): BackgroundSettings {
    const value = settings.birthdayNotices ? 'true' : 'false';
    const updatedAt = this.#deps.clock.now().toISOString();
    this.#deps.db
      .insert(schema.settings)
      .values({ key: BIRTHDAY_NOTICES_KEY, value, updatedAt })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value, updatedAt } })
      .run();
    return this.settings();
  }

  async #run(): Promise<void> {
    await this.#step('reminders', () => this.#fireReminders());
    await this.#step('birthday notices', () => this.#announceBirthdays());
    await this.#step('scheduled tasks', async () => this.#deps.tasks.startDue());
    await this.#step('inbox expiry', async () => void this.#deps.inbox.expire());
  }

  /** One failing part never stops the others. */
  async #step(name: string, action: () => Promise<void>): Promise<void> {
    if (this.#stopped) return;
    try {
      await action();
    } catch (error) {
      // A step interrupted by shutdown fails because the database has closed; that is not news.
      if (!this.#stopped) this.#deps.onInternalError(error, `Scheduler step "${name}" failed`);
    }
  }

  async #fireReminders(): Promise<void> {
    const { reminders, notifier, clock } = this.#deps;
    const due = reminders.due();
    for (const reminder of due.slice(0, MAX_REMINDERS_PER_TICK)) {
      if (this.#stopped) return;
      // Marked first: if showing the notification fails, the reminder still
      // appears as fired on the Today screen rather than firing again forever.
      reminders.markFired(reminder.id);
      await notifier.show({
        title: 'Reminder',
        body: reminderBody(reminder, clock.now()),
        about: { kind: 'reminder', id: reminder.id },
      });
    }
    const rest = due.slice(MAX_REMINDERS_PER_TICK);
    if (rest.length > 0) {
      for (const reminder of rest) reminders.markFired(reminder.id);
      await notifier.show({
        title: 'More reminders were due',
        body: `${rest.length} more reminders came due while the assistant was not running. They are on the Today screen.`,
        about: { kind: 'task' },
      });
    }
  }

  async #announceBirthdays(): Promise<void> {
    const { birthdays, notifier, clock } = this.#deps;
    if (!this.settings().birthdayNotices || clock.now().getHours() < BIRTHDAY_NOTICE_HOUR) return;
    for (const birthday of birthdays.list(7)) {
      if (birthday.daysUntil !== 7 && birthday.daysUntil !== 0) continue;
      const key = `birthday:${birthday.id}:${birthday.nextOccurrence}:${birthday.daysUntil}`;
      if (this.#stopped) return;
      if (!this.#firstTime(key)) continue;
      await notifier.show({ ...birthdayNotice(birthday), about: { kind: 'birthday' } });
    }
  }

  /** Records a one-off notice and reports whether it is new. */
  #firstTime(key: string): boolean {
    const { db, clock } = this.#deps;
    const seen = db.select().from(schema.sentNotices).where(eq(schema.sentNotices.key, key)).get();
    if (seen) return false;
    db.insert(schema.sentNotices).values({ key, sentAt: clock.now().toISOString() }).run();
    return true;
  }
}

function reminderBody(reminder: Reminder, now: Date): string {
  const due = new Date(reminder.fireAt);
  if (now.getTime() - due.getTime() < LATE_MS) return reminder.message;
  const sameDay = due.toDateString() === now.toDateString();
  const when = due.toLocaleString(undefined, sameDay ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' });
  return `${reminder.message} (was due ${sameDay ? 'at ' : ''}${when})`;
}

function birthdayNotice(birthday: Birthday): { title: string; body: string } {
  const age = birthday.turning === null ? '' : ` (turning ${birthday.turning})`;
  if (birthday.daysUntil === 0) {
    return { title: 'Birthday today', body: `Today is ${birthday.name}'s birthday${age}.` };
  }
  const day = new Date(`${birthday.nextOccurrence}T00:00:00`).toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  return { title: 'Birthday in a week', body: `${birthday.name}'s birthday is on ${day}${age}.` };
}
