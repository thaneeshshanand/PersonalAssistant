import { randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import type { Todo } from '@assistant/protocol';
import { schema, type Db } from '../db/drizzle';
import { ToolError } from '../gateway/tool';
import type { Clock } from '../ports';

type Row = typeof schema.todos.$inferSelect;

export interface TodoFilter {
  status?: 'open' | 'done' | 'all';
  tag?: string;
  /** ISO date or datetime; only todos due on or before it. */
  dueBefore?: string;
  limit?: number;
}

export interface TodoInput {
  title: string;
  notes?: string | null;
  dueAt?: string | null;
  priority?: Todo['priority'];
  tags?: string[];
  /** The note to link to; null on a change removes the link. */
  noteId?: string | null;
}

export interface TodoPatch extends Partial<TodoInput> {
  status?: Todo['status'];
}

export class TodoStore {
  readonly #db: Db;
  readonly #clock: Clock;
  readonly #changed: () => void;

  constructor(db: Db, clock: Clock, changed: () => void) {
    this.#db = db;
    this.#clock = clock;
    this.#changed = changed;
  }

  list(filter: TodoFilter = {}): Todo[] {
    const status = filter.status ?? 'open';
    const rows = this.#db.select().from(schema.todos).where(isNull(schema.todos.deletedAt)).all();
    const dueLimit = filter.dueBefore ? endOf(filter.dueBefore) : null;

    const titles = this.#noteTitles();
    return rows
      .map((row) => toTodo(row, titles))
      .filter((todo) => status === 'all' || todo.status === status)
      .filter((todo) => !filter.tag || todo.tags.includes(filter.tag))
      .filter((todo) => dueLimit === null || (todo.dueAt !== null && startOf(todo.dueAt) <= dueLimit))
      .sort(byDueThenCreated)
      .slice(0, filter.limit ?? 100);
  }

  add(input: TodoInput): Todo {
    if (input.noteId) this.#requireNote(input.noteId);
    const now = this.#clock.now().toISOString();
    const row: Row = {
      id: randomUUID(),
      title: input.title,
      notes: input.notes ?? null,
      dueAt: input.dueAt ?? null,
      priority: input.priority ?? 'normal',
      tags: JSON.stringify(input.tags ?? []),
      status: 'open',
      completedAt: null,
      noteId: input.noteId ?? null,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.#db.insert(schema.todos).values(row).run();
    this.#changed();
    return toTodo(row, this.#noteTitles());
  }

  update(id: string, patch: TodoPatch): Todo {
    const existing = this.#require(id);
    if (patch.noteId) this.#requireNote(patch.noteId);
    const now = this.#clock.now().toISOString();
    const status = patch.status ?? existing.status;
    const next: Row = {
      ...existing,
      title: patch.title ?? existing.title,
      notes: patch.notes === undefined ? existing.notes : patch.notes,
      dueAt: patch.dueAt === undefined ? existing.dueAt : patch.dueAt,
      priority: patch.priority ?? existing.priority,
      tags: patch.tags === undefined ? existing.tags : JSON.stringify(patch.tags),
      status,
      completedAt: status === 'done' ? (existing.completedAt ?? now) : null,
      noteId: patch.noteId === undefined ? existing.noteId : patch.noteId,
      updatedAt: now,
    };
    this.#db.update(schema.todos).set(next).where(eq(schema.todos.id, id)).run();
    this.#changed();
    return toTodo(next, this.#noteTitles());
  }

  /** Title for display, or null when the id is unknown. */
  titleOf(id: string): string | null {
    const row = this.#db
      .select({ title: schema.todos.title })
      .from(schema.todos)
      .where(and(eq(schema.todos.id, id), isNull(schema.todos.deletedAt)))
      .get();
    return row?.title ?? null;
  }

  /** Soft delete: the row stays, hidden, so the removal can be undone. */
  remove(id: string): Todo {
    const existing = this.#require(id);
    const now = this.#clock.now().toISOString();
    this.#db
      .update(schema.todos)
      .set({ deletedAt: now, updatedAt: now })
      .where(eq(schema.todos.id, id))
      .run();
    this.#changed();
    return toTodo(existing, this.#noteTitles());
  }

  /** Titles of the notes that still exist, so a link to a removed note reads as no link. */
  #noteTitles(): Map<string, string> {
    const rows = this.#db
      .select({ id: schema.notes.id, title: schema.notes.title })
      .from(schema.notes)
      .where(isNull(schema.notes.deletedAt))
      .all();
    return new Map(rows.map((row) => [row.id, row.title]));
  }

  #requireNote(id: string): void {
    if (!this.#noteTitles().has(id)) throw new ToolError(`There is no note with id "${id}".`);
  }

  #require(id: string): Row {
    const row = this.#db
      .select()
      .from(schema.todos)
      .where(and(eq(schema.todos.id, id), isNull(schema.todos.deletedAt)))
      .get();
    if (!row) throw new ToolError(`There is no todo with id "${id}".`);
    return row;
  }
}

function toTodo(row: Row, noteTitles: Map<string, string>): Todo {
  const noteTitle = row.noteId === null ? undefined : noteTitles.get(row.noteId);
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    note: row.noteId !== null && noteTitle !== undefined ? { id: row.noteId, title: noteTitle } : null,
    dueAt: row.dueAt,
    priority: row.priority,
    tags: JSON.parse(row.tags) as string[],
    status: row.status,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Earliest instant a due value refers to. A bare date means the start of that local day. */
function startOf(value: string): number {
  return new Date(DATE_ONLY.test(value) ? `${value}T00:00:00` : value).getTime();
}

/** Latest instant a limit refers to. A bare date means the end of that local day. */
function endOf(value: string): number {
  return new Date(DATE_ONLY.test(value) ? `${value}T23:59:59.999` : value).getTime();
}

function byDueThenCreated(a: Todo, b: Todo): number {
  if (a.dueAt && b.dueAt) return startOf(a.dueAt) - startOf(b.dueAt);
  if (a.dueAt) return -1;
  if (b.dueAt) return 1;
  return a.createdAt.localeCompare(b.createdAt);
}
