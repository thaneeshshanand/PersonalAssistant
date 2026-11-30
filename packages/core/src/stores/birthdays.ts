import { randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import type { Birthday } from '@assistant/protocol';
import { schema, type Db } from '../db/drizzle';
import { ToolError } from '../gateway/tool';
import type { Clock } from '../ports';
import { MS_PER_DAY } from '../time';

type Row = typeof schema.birthdays.$inferSelect;

export interface BirthdayInput {
  name: string;
  month: number;
  day: number;
  year?: number | null;
  notes?: string | null;
}

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export class BirthdayStore {
  readonly #db: Db;
  readonly #clock: Clock;
  readonly #changed: () => void;

  constructor(db: Db, clock: Clock, changed: () => void) {
    this.#db = db;
    this.#clock = clock;
    this.#changed = changed;
  }

  /** Soonest first. `withinDays` keeps only birthdays coming up in that window. */
  list(withinDays?: number): Birthday[] {
    const today = this.#clock.now();
    return this.#db
      .select()
      .from(schema.birthdays)
      .where(isNull(schema.birthdays.deletedAt))
      .all()
      .map((row) => toBirthday(row, today))
      .filter((birthday) => withinDays === undefined || birthday.daysUntil <= withinDays)
      .sort((a, b) => a.daysUntil - b.daysUntil || a.name.localeCompare(b.name));
  }

  add(input: BirthdayInput, source: 'manual' | 'google' = 'manual'): Birthday {
    checkDate(input.month, input.day, input.year ?? null, this.#clock.now());
    const stamp = this.#clock.now().toISOString();
    const row: Row = {
      id: randomUUID(),
      name: input.name,
      month: input.month,
      day: input.day,
      year: input.year ?? null,
      notes: input.notes ?? null,
      source,
      deletedAt: null,
      createdAt: stamp,
      updatedAt: stamp,
    };
    this.#db.insert(schema.birthdays).values(row).run();
    this.#changed();
    return toBirthday(row, this.#clock.now());
  }

  update(id: string, patch: Partial<BirthdayInput>): Birthday {
    const existing = this.#require(id);
    const next: Row = {
      ...existing,
      name: patch.name ?? existing.name,
      month: patch.month ?? existing.month,
      day: patch.day ?? existing.day,
      year: patch.year === undefined ? existing.year : patch.year,
      notes: patch.notes === undefined ? existing.notes : patch.notes,
      updatedAt: this.#clock.now().toISOString(),
    };
    checkDate(next.month, next.day, next.year, this.#clock.now());
    this.#db.update(schema.birthdays).set(next).where(eq(schema.birthdays.id, id)).run();
    this.#changed();
    return toBirthday(next, this.#clock.now());
  }

  /** Name for display, or null when the id is unknown. */
  nameOf(id: string): string | null {
    const row = this.#db
      .select({ name: schema.birthdays.name })
      .from(schema.birthdays)
      .where(and(eq(schema.birthdays.id, id), isNull(schema.birthdays.deletedAt)))
      .get();
    return row?.name ?? null;
  }

  /** Soft delete, so the removal can be undone. */
  remove(id: string): Birthday {
    const existing = this.#require(id);
    const stamp = this.#clock.now().toISOString();
    this.#db
      .update(schema.birthdays)
      .set({ deletedAt: stamp, updatedAt: stamp })
      .where(eq(schema.birthdays.id, id))
      .run();
    this.#changed();
    return toBirthday(existing, this.#clock.now());
  }

  #require(id: string): Row {
    const row = this.#db
      .select()
      .from(schema.birthdays)
      .where(and(eq(schema.birthdays.id, id), isNull(schema.birthdays.deletedAt)))
      .get();
    if (!row) throw new ToolError(`There is no birthday with id "${id}".`);
    return row;
  }
}

function checkDate(month: number, day: number, year: number | null, now: Date): void {
  const limit = DAYS_IN_MONTH[month - 1];
  if (limit === undefined || day < 1 || day > limit) {
    throw new ToolError(`${month}/${day} is not a real date.`);
  }
  if (month === 2 && day === 29 && year !== null && !isLeapYear(year)) {
    throw new ToolError(`${year} was not a leap year, so 29 February did not exist.`);
  }
  if (year !== null && year > now.getFullYear()) {
    throw new ToolError('The birth year cannot be in the future.');
  }
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** The date a birthday is observed in a given year; 29 February falls back to the 28th. */
function occurrenceIn(year: number, month: number, day: number): Date {
  const observedDay = month === 2 && day === 29 && !isLeapYear(year) ? 28 : day;
  return new Date(year, month - 1, observedDay);
}

function toBirthday(row: Row, now: Date): Birthday {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let next = occurrenceIn(today.getFullYear(), row.month, row.day);
  if (next.getTime() < today.getTime()) next = occurrenceIn(today.getFullYear() + 1, row.month, row.day);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return {
    id: row.id,
    name: row.name,
    month: row.month,
    day: row.day,
    year: row.year,
    notes: row.notes,
    nextOccurrence: `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`,
    daysUntil: Math.round((next.getTime() - today.getTime()) / MS_PER_DAY),
    turning: row.year === null ? null : next.getFullYear() - row.year,
  };
}
