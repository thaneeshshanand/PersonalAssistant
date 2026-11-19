import { randomBytes } from 'node:crypto';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import type { MemoryCategory, MemoryItem } from '@assistant/protocol';
import { schema, type Db } from '../db/drizzle';
import { ToolError } from '../gateway/tool';
import type { Clock } from '../ports';

export const MAX_MEMORY_ITEMS = 200;
export const MAX_MEMORY_LENGTH = 500;
/** How much of the memory is placed in front of the model each turn. */
const PROMPT_ITEM_LIMIT = 60;
const PROMPT_CHAR_LIMIT = 4000;

/** Memory is for facts and preferences, never for credentials. */
const LOOKS_LIKE_A_SECRET =
  /\b(pass ?word|pass ?code|pass ?phrase|api[ _-]?key|secret[ _-]?key|private[ _-]?key|access[ _-]?token|recovery[ _-]?(code|phrase)|pin (code|number)|cvv|card number)\b/i;

type Row = typeof schema.memoryItems.$inferSelect;

export interface MemoryInput {
  content: string;
  category?: MemoryCategory | undefined;
  source: MemoryItem['source'];
  /** The request that saved this had read outside content. */
  afterOutsideContent?: boolean;
}

/**
 * What the assistant remembers about the user between conversations.
 *
 * The assistant can add, correct and take out items; taking out only hides an
 * item, so the user can bring it back. Erasing for good is something only the
 * user does, from the Memory screen.
 */
export class MemoryStore {
  readonly #db: Db;
  readonly #clock: Clock;
  readonly #changed: () => void;

  constructor(db: Db, clock: Clock, changed: () => void) {
    this.#db = db;
    this.#clock = clock;
    this.#changed = changed;
  }

  /** Everything currently remembered, most recently changed first. */
  active(): MemoryItem[] {
    return this.#db
      .select()
      .from(schema.memoryItems)
      .where(isNull(schema.memoryItems.removedAt))
      .all()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(toItem);
  }

  /** Items the assistant took out, which the user can restore or erase. */
  removed(): MemoryItem[] {
    return this.#db
      .select()
      .from(schema.memoryItems)
      .where(isNotNull(schema.memoryItems.removedAt))
      .all()
      .sort((a, b) => (b.removedAt ?? '').localeCompare(a.removedAt ?? ''))
      .map(toItem);
  }

  /** The part of memory that fits in front of the model. */
  forPrompt(): MemoryItem[] {
    const chosen: MemoryItem[] = [];
    let used = 0;
    for (const item of this.active().slice(0, PROMPT_ITEM_LIMIT)) {
      used += item.content.length;
      if (used > PROMPT_CHAR_LIMIT) break;
      chosen.push(item);
    }
    return chosen;
  }

  search(query: string | undefined): MemoryItem[] {
    const needle = query?.trim().toLowerCase();
    const all = this.active();
    return needle ? all.filter((item) => item.content.toLowerCase().includes(needle)) : all;
  }

  save(input: MemoryInput): MemoryItem {
    const content = clean(input.content);
    const existing = this.active().find((item) => item.content.toLowerCase() === content.toLowerCase());
    if (existing) return existing;
    if (this.active().length >= MAX_MEMORY_ITEMS) {
      throw new ToolError('Memory is full. The user can remove items on the Memory screen.');
    }
    const stamp = this.#clock.now().toISOString();
    const row: Row = {
      id: this.#newId(),
      content,
      category: input.category ?? 'other',
      source: input.source,
      afterOutsideContent: input.afterOutsideContent ?? false,
      createdAt: stamp,
      updatedAt: stamp,
      removedAt: null,
    };
    this.#db.insert(schema.memoryItems).values(row).run();
    this.#changed();
    return toItem(row);
  }

  update(id: string, content: string, afterOutsideContent = false): MemoryItem {
    const row = this.#require(id);
    const next: Row = {
      ...row,
      content: clean(content),
      // Once an item has been shaped by outside content it stays marked.
      afterOutsideContent: row.afterOutsideContent || afterOutsideContent,
      updatedAt: this.#clock.now().toISOString(),
    };
    this.#db.update(schema.memoryItems).set(next).where(eq(schema.memoryItems.id, id)).run();
    this.#changed();
    return toItem(next);
  }

  /** Takes an item out of memory without erasing it. */
  remove(id: string): MemoryItem {
    const row = this.#require(id);
    this.#db
      .update(schema.memoryItems)
      .set({ removedAt: this.#clock.now().toISOString() })
      .where(eq(schema.memoryItems.id, id))
      .run();
    this.#changed();
    return toItem(row);
  }

  restore(id: string): MemoryItem {
    const row = this.#db
      .select()
      .from(schema.memoryItems)
      .where(and(eq(schema.memoryItems.id, id), isNotNull(schema.memoryItems.removedAt)))
      .get();
    if (!row) throw new ToolError('That item is not among the removed ones.');
    this.#db.update(schema.memoryItems).set({ removedAt: null }).where(eq(schema.memoryItems.id, id)).run();
    this.#changed();
    return toItem(row);
  }

  /** Erases one item for good, whether it is active or removed. */
  erase(id: string): boolean {
    const result = this.#db.delete(schema.memoryItems).where(eq(schema.memoryItems.id, id)).run();
    if (result.changes > 0) this.#changed();
    return result.changes > 0;
  }

  /** Erases everything for good. */
  eraseAll(): number {
    const result = this.#db.delete(schema.memoryItems).run();
    if (result.changes > 0) this.#changed();
    return result.changes;
  }

  contentOf(id: string): string | null {
    const row = this.#db
      .select({ content: schema.memoryItems.content })
      .from(schema.memoryItems)
      .where(and(eq(schema.memoryItems.id, id), isNull(schema.memoryItems.removedAt)))
      .get();
    return row?.content ?? null;
  }

  #require(id: string): Row {
    const row = this.#db
      .select()
      .from(schema.memoryItems)
      .where(and(eq(schema.memoryItems.id, id), isNull(schema.memoryItems.removedAt)))
      .get();
    if (!row) throw new ToolError(`There is no memory item with id "${id}".`);
    return row;
  }

  /** Short ids, because they are repeated to the model for every item on every turn. */
  #newId(): string {
    for (;;) {
      const id = randomBytes(4).toString('hex');
      const taken = this.#db
        .select({ id: schema.memoryItems.id })
        .from(schema.memoryItems)
        .where(eq(schema.memoryItems.id, id))
        .get();
      if (!taken) return id;
    }
  }
}

/** One line of plain text, with nothing that could pass for a credential. */
function clean(raw: string): string {
  const content = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (content.length === 0) throw new ToolError('There is nothing to remember.');
  if (content.length > MAX_MEMORY_LENGTH) {
    throw new ToolError(`A memory item can be at most ${MAX_MEMORY_LENGTH} characters.`);
  }
  if (LOOKS_LIKE_A_SECRET.test(content)) {
    throw new ToolError('Passwords, keys and similar secrets are not kept in memory.');
  }
  return content;
}

function toItem(row: Row): MemoryItem {
  return {
    id: row.id,
    content: row.content,
    category: row.category,
    source: row.source,
    afterOutsideContent: row.afterOutsideContent,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
