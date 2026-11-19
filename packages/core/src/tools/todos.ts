import { z } from 'zod';
import { defineTool, type AnyTool, type ToolDescription } from '../gateway/tool';
import type { TodoStore } from '../stores/todos';
import { compact, DateOrDateTime, field, Id, named } from './shared';

const Title = z.string().trim().min(1).max(200);
const Notes = z.string().trim().max(2000);
const Priority = z.enum(['low', 'normal', 'high']);
const Tags = z.array(z.string().trim().min(1).max(30)).max(10);

export function createTodoTools(todos: TodoStore): AnyTool[] {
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
      description: "Add one item to the user's todo list.",
      input: z.strictObject({
        title: Title,
        notes: Notes.optional(),
        dueAt: DateOrDateTime.optional(),
        priority: Priority.optional(),
        tags: Tags.optional(),
      }),
      capability: 'todos.write',
      effect: 'write',
      baseRisk: 1,
      returnsUntrusted: false,
      describe: (input) => ({
        title: `Add todo "${input.title}"`,
        fields: compact([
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
        'Pass null for notes or dueAt to clear them.',
      input: z.strictObject({
        id: Id,
        title: Title.optional(),
        notes: Notes.nullable().optional(),
        dueAt: DateOrDateTime.nullable().optional(),
        priority: Priority.optional(),
        tags: Tags.optional(),
        status: z.enum(['open', 'done']).optional(),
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
