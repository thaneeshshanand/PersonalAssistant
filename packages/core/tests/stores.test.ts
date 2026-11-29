import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ToolError } from '../src/gateway/tool';
import { BirthdayStore } from '../src/stores/birthdays';
import { NoteStore, NOTE_BODY_LIMIT } from '../src/stores/notes';
import { ReminderStore } from '../src/stores/reminders';
import { TodoStore } from '../src/stores/todos';
import { createTestDb, fixedClock, type TestDb } from './helpers';

let testDb: TestDb;
let clock: ReturnType<typeof fixedClock>;
let changes: number;

beforeEach(() => {
  clock = fixedClock('2026-03-10T12:00:00Z');
  testDb = createTestDb(clock);
  changes = 0;
});

afterEach(() => testDb.cleanup());

const changed = (): void => {
  changes += 1;
};

describe('todos', () => {
  it('adds, completes and reopens', () => {
    const todos = new TodoStore(testDb.db, clock, changed);
    const created = todos.add({ title: 'Buy milk', tags: ['shopping'] });
    expect(created).toMatchObject({ title: 'Buy milk', status: 'open', priority: 'normal', tags: ['shopping'] });

    const done = todos.update(created.id, { status: 'done' });
    expect(done.completedAt).not.toBeNull();
    expect(todos.list()).toHaveLength(0);
    expect(todos.list({ status: 'done' })).toHaveLength(1);

    expect(todos.update(created.id, { status: 'open' }).completedAt).toBeNull();
    expect(changes).toBe(3);
  });

  it('clears a field only when asked to with null', () => {
    const todos = new TodoStore(testDb.db, clock, changed);
    const created = todos.add({ title: 'Call dentist', notes: 'Ask about Friday', dueAt: '2026-03-12' });
    expect(todos.update(created.id, { title: 'Ring dentist' })).toMatchObject({
      notes: 'Ask about Friday',
      dueAt: '2026-03-12',
    });
    expect(todos.update(created.id, { notes: null, dueAt: null })).toMatchObject({ notes: null, dueAt: null });
  });

  it('hides a removed todo but keeps the row so it can be restored', () => {
    const todos = new TodoStore(testDb.db, clock, changed);
    const created = todos.add({ title: 'Temporary' });
    todos.remove(created.id);

    expect(todos.list({ status: 'all' })).toHaveLength(0);
    expect(() => todos.update(created.id, { title: 'x' })).toThrow(ToolError);
    const row = testDb.sqlite.prepare('SELECT deleted_at FROM todos WHERE id = ?').get(created.id) as {
      deleted_at: string | null;
    };
    expect(row.deleted_at).not.toBeNull();
  });

  it('orders by due date and filters by "due before" inclusively', () => {
    const todos = new TodoStore(testDb.db, clock, changed);
    todos.add({ title: 'No date' });
    todos.add({ title: 'Later', dueAt: '2026-03-20' });
    todos.add({ title: 'Sooner', dueAt: '2026-03-11T09:00:00+00:00' });

    expect(todos.list().map((todo) => todo.title)).toEqual(['Sooner', 'Later', 'No date']);
    expect(todos.list({ dueBefore: '2026-03-11' }).map((todo) => todo.title)).toEqual(['Sooner']);
    expect(todos.list({ dueBefore: '2026-03-20' })).toHaveLength(2);
  });

  it('reports an unknown id in words the model can relay', () => {
    const todos = new TodoStore(testDb.db, clock, changed);
    expect(() => todos.remove('nope')).toThrow(/no todo with id/);
  });
});

describe('notes', () => {
  it('adds, changes and lists without the text', () => {
    const notes = new NoteStore(testDb.db, clock, changed);
    const created = notes.add({ title: 'Grocery list', body: 'milk\neggs' });
    expect(notes.get(created.id).body).toBe('milk\neggs');

    notes.update(created.id, { title: 'Groceries' });
    expect(notes.get(created.id)).toMatchObject({ title: 'Groceries', body: 'milk\neggs' });
    expect(notes.list()).toEqual([expect.objectContaining({ id: created.id, title: 'Groceries' })]);
    expect(notes.list()[0]).not.toHaveProperty('body');
    expect(changes).toBe(2);
  });

  it('refuses a save over a note that changed since it was opened', () => {
    const notes = new NoteStore(testDb.db, clock, changed);
    const opened = notes.add({ title: 'Grocery list', body: 'milk' });
    clock.advance(1000);
    notes.append(opened.id, 'eggs');

    expect(() => notes.update(opened.id, { body: 'bread' }, opened.updatedAt)).toThrow(/changed since/);
    expect(notes.get(opened.id).body).toBe('milk\neggs');
    const now = notes.get(opened.id);
    expect(notes.update(opened.id, { body: 'bread' }, now.updatedAt).body).toBe('bread');
  });

  it('adds a line to the end and leaves the rest as it was', () => {
    const notes = new NoteStore(testDb.db, clock, changed);
    const created = notes.add({ title: 'Grocery list' });
    expect(notes.append(created.id, 'milk').body).toBe('milk');
    expect(notes.append(created.id, 'eggs').body).toBe('milk\neggs');
  });

  it('refuses an addition that would pass the limit, and keeps the note whole', () => {
    const notes = new NoteStore(testDb.db, clock, changed);
    const created = notes.add({ title: 'Long', body: 'x'.repeat(NOTE_BODY_LIMIT - 2) });
    expect(() => notes.append(created.id, 'more')).toThrow(/longer than/);
    expect(notes.get(created.id).body).toHaveLength(NOTE_BODY_LIMIT - 2);
  });

  it('hides a removed note but keeps the row so it can be restored', () => {
    const notes = new NoteStore(testDb.db, clock, changed);
    const created = notes.add({ title: 'Temporary', body: 'text' });
    notes.remove(created.id);

    expect(notes.list()).toHaveLength(0);
    expect(notes.titleOf(created.id)).toBeNull();
    expect(() => notes.get(created.id)).toThrow(/no note with id/);
    const row = testDb.sqlite.prepare('SELECT deleted_at FROM notes WHERE id = ?').get(created.id) as {
      deleted_at: string | null;
    };
    expect(row.deleted_at).not.toBeNull();
  });
});

describe('a todo linked to a note', () => {
  it('holds only the link, and shows the title the note has now', () => {
    const notes = new NoteStore(testDb.db, clock, changed);
    const todos = new TodoStore(testDb.db, clock, changed);
    const note = notes.add({ title: 'Grocery list', body: 'milk\neggs' });
    const todo = todos.add({ title: 'Grocery list', noteId: note.id });

    expect(todo.note).toEqual({ id: note.id, title: 'Grocery list' });
    expect(todo.notes).toBeNull();
    const row = testDb.sqlite.prepare('SELECT * FROM todos WHERE id = ?').get(todo.id) as Record<string, unknown>;
    expect(JSON.stringify(row)).not.toContain('milk');

    notes.update(note.id, { title: 'Shopping' });
    expect(todos.list()[0]?.note).toEqual({ id: note.id, title: 'Shopping' });
  });

  it('reads as no link once the note is removed', () => {
    const notes = new NoteStore(testDb.db, clock, changed);
    const todos = new TodoStore(testDb.db, clock, changed);
    const note = notes.add({ title: 'Grocery list' });
    todos.add({ title: 'Shop', noteId: note.id });
    notes.remove(note.id);
    expect(todos.list()[0]?.note).toBeNull();
  });

  it('refuses a link to a note that does not exist, and unlinks with null', () => {
    const notes = new NoteStore(testDb.db, clock, changed);
    const todos = new TodoStore(testDb.db, clock, changed);
    expect(() => todos.add({ title: 'Shop', noteId: 'nope' })).toThrow(/no note with id/);
    expect(todos.list()).toHaveLength(0);

    const note = notes.add({ title: 'Grocery list' });
    const todo = todos.add({ title: 'Shop', noteId: note.id });
    expect(() => todos.update(todo.id, { noteId: 'nope' })).toThrow(/no note with id/);
    expect(todos.update(todo.id, { title: 'Shopping' }).note?.id).toBe(note.id);
    expect(todos.update(todo.id, { noteId: null }).note).toBeNull();
  });
});

describe('reminders', () => {
  it('refuses a one-off time in the past but accepts a repeating one', () => {
    const reminders = new ReminderStore(testDb.db, clock, changed);
    expect(() => reminders.add({ message: 'Too late', fireAt: '2026-03-09T12:00:00Z' })).toThrow(/past/);
    expect(
      reminders.add({ message: 'Standup', fireAt: '2026-03-02T09:00:00Z', recurrence: 'FREQ=WEEKLY;BYDAY=MO' }),
    ).toMatchObject({ status: 'scheduled' });
  });

  it('cancels once and lists soonest first', () => {
    const reminders = new ReminderStore(testDb.db, clock, changed);
    const later = reminders.add({ message: 'Later', fireAt: '2026-03-12T09:00:00Z' });
    reminders.add({ message: 'Sooner', fireAt: '2026-03-11T09:00:00Z' });
    expect(reminders.list().map((reminder) => reminder.message)).toEqual(['Sooner', 'Later']);

    reminders.cancel(later.id);
    expect(reminders.list()).toHaveLength(1);
    expect(reminders.list('all')).toHaveLength(2);
    expect(() => reminders.cancel(later.id)).toThrow(/no longer scheduled/);
  });

  it('changes the wording of a reminder whose time has just come without refusing it as past', () => {
    const reminders = new ReminderStore(testDb.db, clock, changed);
    const due = reminders.add({ message: 'Tea', fireAt: '2026-03-10T12:30:00Z' });
    clock.advance(45 * 60_000);
    expect(reminders.update(due.id, { message: 'Green tea' })).toMatchObject({ message: 'Green tea', fireAt: due.fireAt });
    expect(() => reminders.update(due.id, { fireAt: '2026-03-10T12:40:00Z' })).toThrow(/past/);
    expect(reminders.update(due.id, { fireAt: '2026-03-10T14:00:00Z' }).fireAt).toBe('2026-03-10T14:00:00Z');
  });
});

describe('birthdays', () => {
  it('works out the next occurrence, days away and age', () => {
    const birthdays = new BirthdayStore(testDb.db, clock, changed);
    const upcoming = birthdays.add({ name: 'Ada', month: 3, day: 17, year: 1990 });
    expect(upcoming).toMatchObject({ nextOccurrence: '2026-03-17', daysUntil: 7, turning: 36 });

    const passed = birthdays.add({ name: 'Grace', month: 1, day: 5 });
    expect(passed).toMatchObject({ nextOccurrence: '2027-01-05', turning: null });

    const today = birthdays.add({ name: 'Linus', month: 3, day: 10 });
    expect(today.daysUntil).toBe(0);
    expect(birthdays.list().map((birthday) => birthday.name)).toEqual(['Linus', 'Ada', 'Grace']);
    expect(birthdays.list(7).map((birthday) => birthday.name)).toEqual(['Linus', 'Ada']);
  });

  it('observes 29 February on the 28th outside leap years', () => {
    const birthdays = new BirthdayStore(testDb.db, fixedClock('2027-01-15T12:00:00Z'), changed);
    expect(birthdays.add({ name: 'Leap', month: 2, day: 29, year: 2000 }).nextOccurrence).toBe('2027-02-28');
    const leapYear = new BirthdayStore(testDb.db, fixedClock('2028-01-15T12:00:00Z'), changed);
    expect(leapYear.list().find((birthday) => birthday.name === 'Leap')?.nextOccurrence).toBe('2028-02-29');
  });

  it('rejects dates that do not exist', () => {
    const birthdays = new BirthdayStore(testDb.db, clock, changed);
    expect(() => birthdays.add({ name: 'X', month: 2, day: 30 })).toThrow(/not a real date/);
    expect(() => birthdays.add({ name: 'X', month: 4, day: 31 })).toThrow(/not a real date/);
    expect(() => birthdays.add({ name: 'X', month: 2, day: 29, year: 2001 })).toThrow(/leap year/);
    expect(() => birthdays.add({ name: 'X', month: 5, day: 1, year: 2090 })).toThrow(/future/);
  });

  it('hides a removed birthday', () => {
    const birthdays = new BirthdayStore(testDb.db, clock, changed);
    const created = birthdays.add({ name: 'Ada', month: 3, day: 17 });
    birthdays.remove(created.id);
    expect(birthdays.list()).toHaveLength(0);
    expect(() => birthdays.update(created.id, { name: 'x' })).toThrow(ToolError);
  });
});
