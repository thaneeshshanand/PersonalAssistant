import { randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import type { Note, NoteSummary } from '@assistant/protocol';
import { schema, type Db } from '../db/drizzle';
import { ToolError } from '../gateway/tool';
import type { Clock } from '../ports';

type Row = typeof schema.notes.$inferSelect;

/** The most text one note holds. Adding to a note is refused past this, never cut short. */
export const NOTE_BODY_LIMIT = 10_000;
/** How many notes there can be, so nothing can fill the database with them. */
export const NOTE_LIMIT = 500;

export interface NotePatch {
  title?: string;
  body?: string;
}

export class NoteStore {
  readonly #db: Db;
  readonly #clock: Clock;
  readonly #changed: () => void;

  constructor(db: Db, clock: Clock, changed: () => void) {
    this.#db = db;
    this.#clock = clock;
    this.#changed = changed;
  }

  /** Every note without its text, most recently changed first. */
  list(): NoteSummary[] {
    return this.#live()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title))
      .map(({ id, title, createdAt, updatedAt }) => ({ id, title, createdAt, updatedAt }));
  }

  get(id: string): Note {
    return toNote(this.#require(id));
  }

  add(input: { title: string; body?: string }): Note {
    if (this.#live().length >= NOTE_LIMIT) {
      throw new ToolError(`There are already ${NOTE_LIMIT} notes. Remove one before adding another.`);
    }
    const now = this.#clock.now().toISOString();
    const row: Row = {
      id: randomUUID(),
      title: input.title,
      body: input.body ?? '',
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.#db.insert(schema.notes).values(row).run();
    this.#changed();
    return toNote(row);
  }

  /**
   * `seenAt` is when the note last changed as the caller saw it. When given
   * and the note has changed since, nothing is written.
   */
  update(id: string, patch: NotePatch, seenAt?: string): Note {
    const existing = this.#require(id);
    if (seenAt !== undefined && seenAt !== existing.updatedAt) {
      throw new ToolError('This note has changed since it was opened. Load the new text first.');
    }
    const next: Row = {
      ...existing,
      title: patch.title ?? existing.title,
      body: patch.body ?? existing.body,
      updatedAt: this.#clock.now().toISOString(),
    };
    this.#db.update(schema.notes).set(next).where(eq(schema.notes.id, id)).run();
    this.#changed();
    return toNote(next);
  }

  /** Adds text as a new line at the end, leaving what is there untouched. */
  append(id: string, text: string): Note {
    const existing = this.#require(id);
    const separator = existing.body === '' || existing.body.endsWith('\n') ? '' : '\n';
    const body = `${existing.body}${separator}${text}`;
    if (body.length > NOTE_BODY_LIMIT) {
      throw new ToolError(`That would make the note longer than ${NOTE_BODY_LIMIT} characters.`);
    }
    return this.update(id, { body });
  }

  /** Title for display, or null when the id is unknown or the note was removed. */
  titleOf(id: string): string | null {
    const row = this.#db
      .select({ title: schema.notes.title })
      .from(schema.notes)
      .where(and(eq(schema.notes.id, id), isNull(schema.notes.deletedAt)))
      .get();
    return row?.title ?? null;
  }

  /** Soft delete: the row stays, hidden, so the removal can be undone. */
  remove(id: string): Note {
    const existing = this.#require(id);
    const now = this.#clock.now().toISOString();
    this.#db
      .update(schema.notes)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(schema.notes.id, id))
      .run();
    this.#changed();
    return toNote(existing);
  }

  #live(): Row[] {
    return this.#db.select().from(schema.notes).where(isNull(schema.notes.deletedAt)).all();
  }

  #require(id: string): Row {
    const row = this.#db
      .select()
      .from(schema.notes)
      .where(and(eq(schema.notes.id, id), isNull(schema.notes.deletedAt)))
      .get();
    if (!row) throw new ToolError(`There is no note with id "${id}".`);
    return row;
  }
}

function toNote(row: Row): Note {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
