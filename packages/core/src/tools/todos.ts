import { z } from 'zod';
import { Priority, TodoNotes as Notes, TodoTags as Tags, TodoTitle as Title } from '@assistant/protocol';
import { defineTool, type AnyTool, type ToolDescription } from '../gateway/tool';
import type { NoteStore } from '../stores/notes';
import type { TodoStore } from '../stores/todos';
import { compact, DateOrDateTime, field, Id, named } from './shared';

const NOTE_ID = 'The id of a note to link this todo to, from note_list. The todo then points at the note; nothing is copied.';

export function createTodoTools(todos: TodoStore, notes: NoteStore): AnyTool[] {
  return [
    defineTool({
      name: 'todo_list',
      description:
        "List the user's todos. By default only open ones. Use this to find a todo's id before changing it.",
      input: z.strictObject({
        status: z.enum(['open', 'done', 'all']).optional().describe('Defaults to open.'),
        tag: z.string().trim().min(1).max(30).optional(),
        dueBefore: DateOrDateTime.optional().describe('Only todos due on or before this date.'),
        limit: z.number().int().min(1).max(100).optional(),
      }),
      capability: 'todos.read',
      effect: 'read',
      baseRisk: 0,
      returnsUntrusted: false,
      describe: (input) => ({
        title: `Read todos (${input.status ?? 'open'})`,
        fields: compact([field('Tag', input.tag), field('Due before', input.dueBefore)]),
      }),
      execute: (input) => ({ todos: todos.list(input) }),
    }),

    defineTool({
      name: 'todo_add',
      description:
        "Add one item to the user's todo list. To put a note on the list, add one todo with the note's id as noteId.",
      input: z.strictObject({
        title: Title,
        notes: Notes.optional(),
        dueAt: DateOrDateTime.optional(),
        priority: Priority.optional(),
        tags: Tags.optional(),
        noteId: Id.optional().describe(NOTE_ID),
      }),
      capability: 'todos.write',
      effect: 'write',
      baseRisk: 1,
      returnsUntrusted: false,
      describe: (input) => ({
        title: `Add todo "${input.title}"`,
        fields: compact([
          // The note is named from the store, never from what the model calls it.
          field('Linked note', input.noteId === undefined ? undefined : named(notes.titleOf(input.noteId))),
          field('Due', input.dueAt),
          field('Priority', input.priority),
          field('Tags', input.tags?.join(', ')),
          field('Notes', input.notes),
        ]),
      }),
      execute: (input) => ({ todo: todos.add(input) }),
    }),

    defineTool({
      name: 'todo_update',
      description:
        'Change an existing todo: its title, notes, due date, priority, tags, or mark it done or open again. ' +
        'Pass null for notes or dueAt to clear them, and null for noteId to remove the link to a note.',
      input: z.strictObject({
        id: Id,
        title: Title.optional(),
        notes: Notes.nullable().optional(),
        dueAt: DateOrDateTime.nullable().optional(),
        priority: Priority.optional(),
        tags: Tags.optional(),
        status: z.enum(['open', 'done']).optional(),
        noteId: Id.nullable().optional().describe(NOTE_ID),
      }),
      capability: 'todos.write',
      effect: 'write',
      baseRisk: 1,
      returnsUntrusted: false,
      describe: ({ id, ...changes }): ToolDescription => ({
        title: `${changes.status === 'done' ? 'Mark as done:' : 'Change todo'} ${named(todos.titleOf(id))}`,
        fields: compact([
          field('New title', changes.title),
          field('Status', changes.status),
          field('Due', changes.dueAt === null ? '(cleared)' : changes.dueAt),
          field('Priority', changes.priority),
          field('Tags', changes.tags?.join(', ')),
          field('Notes', changes.notes === null ? '(cleared)' : changes.notes),
          field(
            'Linked note',
            changes.noteId === undefined
              ? undefined
              : changes.noteId === null
                ? '(link removed)'
                : named(notes.titleOf(changes.noteId)),
          ),
        ]),
      }),
      execute: ({ id, ...patch }) => ({ todo: todos.update(id, patch) }),
    }),

    defineTool({
      name: 'todo_delete',
      description: "Remove a todo from the user's list. The user can restore it later.",
      input: z.strictObject({ id: Id }),
      capability: 'todos.write',
      effect: 'write',
      baseRisk: 1,
      returnsUntrusted: false,
      describe: (input) => ({ title: `Remove todo ${named(todos.titleOf(input.id))}`, fields: [] }),
      execute: (input) => ({ removed: todos.remove(input.id) }),
    }),
  ];
}
