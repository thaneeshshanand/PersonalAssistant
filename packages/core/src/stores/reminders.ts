import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Reminder } from '@assistant/protocol';
import { schema, type Db } from '../db/drizzle';
import { ToolError } from '../gateway/tool';
import type { Clock } from '../ports';

type Row = typeof schema.reminders.$inferSelect;

export interface ReminderInput {
  message: string;
  fireAt: string;
  recurrence?: string | null;
  todoId?: string | null;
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
      .sort((a, b) => new Date(a.fireAt).getTime() - new Date(b.fireAt).getTime());
  }

  add(input: ReminderInput): Reminder {
    const now = this.#clock.now();
    // A one-off reminder in the past could never fire; allow a minute of slack.
    if (!input.recurrence && new Date(input.fireAt).getTime() < now.getTime() - 60_000) {
      throw new ToolError('That time is already in the past.');
    }
    const stamp = now.toISOString();
    const row: Row = {
      id: randomUUID(),
      message: input.message,
      fireAt: input.fireAt,
      recurrence: input.recurrence ?? null,
      todoId: input.todoId ?? null,
      status: 'scheduled',
      createdAt: stamp,
      updatedAt: stamp,
    };
    this.#db.insert(schema.reminders).values(row).run();
    this.#changed();
    return toReminder(row);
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
    const row = this.#db.select().from(schema.reminders).where(eq(schema.reminders.id, id)).get();
    if (!row) throw new ToolError(`There is no reminder with id "${id}".`);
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
}

function toReminder(row: Row): Reminder {
  return {
    id: row.id,
    message: row.message,
    fireAt: row.fireAt,
    recurrence: row.recurrence,
    todoId: row.todoId,
    status: row.status,
    createdAt: row.createdAt,
  };
}
