import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Reminder } from '@assistant/protocol';
import { schema, type Db } from '../db/drizzle';
import { ToolError } from '../gateway/tool';
import type { Clock } from '../ports';
import { nextOccurrence, parseRecurrence, RecurrenceError } from '../scheduler/recurrence';
import { localDate } from '../scheduler/schedule';

type Row = typeof schema.reminders.$inferSelect;

export interface ReminderInput {
  message: string;
  fireAt: string;
  recurrence?: string | null;
  todoId?: string | null;
}

export interface ReminderPatch {
  message?: string;
  fireAt?: string;
  recurrence?: string | null;
}

export class ReminderStore {
  readonly #db: Db;
  readonly #clock: Clock;
  readonly #changed: () => void;

  constructor(db: Db, clock: Clock, changed: () => void) {
    this.#db = db;
    this.#clock = clock;
    this.#changed = changed;
  }

  list(status: 'scheduled' | 'all' = 'scheduled'): Reminder[] {
    return this.#db
      .select()
      .from(schema.reminders)
      .all()
      .filter((row) => status === 'all' || row.status === 'scheduled')
      .map(toReminder)
      .sort(byFireTime);
  }

  /** Reminders scheduled for today, and those that already fired today. */
  today(): Reminder[] {
    const today = localDate(this.#clock.now());
    return this.#db
      .select()
      .from(schema.reminders)
      .all()
      .filter(
        (row) =>
          (row.status === 'scheduled' && localDate(new Date(row.fireAt)) <= today) ||
          (row.status === 'fired' && row.lastFiredAt !== null && localDate(new Date(row.lastFiredAt)) === today),
      )
      .map(toReminder)
      .sort(byFireTime);
  }

  add(input: ReminderInput): Reminder {
    const now = this.#clock.now();
    this.#check(input.fireAt, input.recurrence ?? null, now);
    const stamp = now.toISOString();
    const row: Row = {
      id: randomUUID(),
      message: input.message,
      fireAt: input.fireAt,
      recurrence: input.recurrence ?? null,
      todoId: input.todoId ?? null,
      status: 'scheduled',
      lastFiredAt: null,
      createdAt: stamp,
      updatedAt: stamp,
    };
    this.#db.insert(schema.reminders).values(row).run();
    this.#changed();
    return toReminder(row);
  }

  /** Changes a reminder that has not fired yet. Null for recurrence stops it repeating. */
  update(id: string, patch: ReminderPatch): Reminder {
    const row = this.#require(id);
    if (row.status !== 'scheduled') throw new ToolError('That reminder is no longer scheduled.');
    const now = this.#clock.now();
    const next: Row = {
      ...row,
      message: patch.message ?? row.message,
      fireAt: patch.fireAt ?? row.fireAt,
      recurrence: patch.recurrence === undefined ? row.recurrence : patch.recurrence,
      updatedAt: now.toISOString(),
    };
    // A change of wording alone must not be refused because the time has just passed.
    if (next.fireAt !== row.fireAt || next.recurrence !== row.recurrence) this.#check(next.fireAt, next.recurrence, now);
    this.#db.update(schema.reminders).set(next).where(eq(schema.reminders.id, id)).run();
    this.#changed();
    return toReminder(next);
  }

  /** Refuses a repeat rule that cannot be honoured, and a one-off time that has already gone. */
  #check(fireAt: string, recurrence: string | null, now: Date): void {
    if (recurrence) {
      try {
        parseRecurrence(recurrence);
      } catch (error) {
        if (error instanceof RecurrenceError) throw new ToolError(error.message);
        throw error;
      }
    } else if (new Date(fireAt).getTime() < now.getTime() - 60_000) {
      // A one-off reminder in the past could never fire; allow a minute of slack.
      throw new ToolError('That time is already in the past.');
    }
  }

  /** Message for display, or null when the id is unknown. */
  messageOf(id: string): string | null {
    const row = this.#db
      .select({ message: schema.reminders.message })
      .from(schema.reminders)
      .where(eq(schema.reminders.id, id))
      .get();
    return row?.message ?? null;
  }

  cancel(id: string): Reminder {
    const row = this.#require(id);
    if (row.status !== 'scheduled') throw new ToolError('That reminder is no longer scheduled.');
    const updatedAt = this.#clock.now().toISOString();
    this.#db
      .update(schema.reminders)
      .set({ status: 'cancelled', updatedAt })
      .where(eq(schema.reminders.id, id))
      .run();
    this.#changed();
    return toReminder({ ...row, status: 'cancelled' });
  }

  /** When the next scheduled reminder is due, or null when none is waiting. */
  nextDue(): Date | null {
    const times = this.list('scheduled').map((reminder) => new Date(reminder.fireAt).getTime());
    return times.length === 0 ? null : new Date(Math.min(...times));
  }

  /** Reminders whose time has come. */
  due(): Reminder[] {
    const now = this.#clock.now().getTime();
    return this.list('scheduled').filter((reminder) => new Date(reminder.fireAt).getTime() <= now);
  }

  /**
   * Records that a reminder notified the user. A one-off reminder is finished;
   * a repeating one moves to its next occurrence, or finishes if its rule has ended.
   */
  markFired(id: string): void {
    const row = this.#require(id);
    const now = this.#clock.now();
    const stamp = now.toISOString();
    const next = row.recurrence ? nextOccurrence(parseRecurrence(row.recurrence), new Date(row.fireAt), now) : null;
    this.#db
      .update(schema.reminders)
      .set(
        next === null
          ? { status: 'fired', lastFiredAt: stamp, updatedAt: stamp }
          : { fireAt: next.toISOString(), lastFiredAt: stamp, updatedAt: stamp },
      )
      .where(eq(schema.reminders.id, id))
      .run();
    this.#changed();
  }

  /**
   * Brings a reminder back in a while. A repeating reminder keeps its rhythm:
   * the snooze is a separate one-off copy.
   */
  snooze(id: string, minutes: number): Reminder {
    const row = this.#require(id);
    if (row.status === 'cancelled') throw new ToolError('That reminder was cancelled.');
    const now = this.#clock.now();
    const fireAt = new Date(now.getTime() + minutes * 60_000).toISOString();
    if (row.recurrence) return this.add({ message: row.message, fireAt, todoId: row.todoId });

    const updatedAt = now.toISOString();
    this.#db
      .update(schema.reminders)
      .set({ fireAt, status: 'scheduled', updatedAt })
      .where(eq(schema.reminders.id, id))
      .run();
    this.#changed();
    return toReminder({ ...row, fireAt, status: 'scheduled' });
  }

  #require(id: string): Row {
    const row = this.#db.select().from(schema.reminders).where(eq(schema.reminders.id, id)).get();
    if (!row) throw new ToolError(`There is no reminder with id "${id}".`);
    return row;
  }
}

function byFireTime(a: Reminder, b: Reminder): number {
  return new Date(a.fireAt).getTime() - new Date(b.fireAt).getTime();
}

function toReminder(row: Row): Reminder {
  return {
    id: row.id,
    message: row.message,
    fireAt: row.fireAt,
    recurrence: row.recurrence,
    todoId: row.todoId,
    status: row.status,
    lastFiredAt: row.lastFiredAt,
    createdAt: row.createdAt,
  };
}
