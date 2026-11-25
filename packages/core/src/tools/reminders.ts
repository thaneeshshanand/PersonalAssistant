import { z } from 'zod';
import { ReminderMessage, RepeatRule as Recurrence } from '@assistant/protocol';
import { defineTool, type AnyTool } from '../gateway/tool';
import type { ReminderStore } from '../stores/reminders';
import { compact, DateTime, field, Id, named } from './shared';

export function createReminderTools(reminders: ReminderStore): AnyTool[] {
  return [
    defineTool({
      name: 'reminder_list',
      description: "List the user's reminders. By default only those still scheduled.",
      input: z.strictObject({
        status: z.enum(['scheduled', 'all']).optional().describe('Defaults to scheduled.'),
      }),
      capability: 'reminders.read',
      effect: 'read',
      baseRisk: 0,
      returnsUntrusted: false,
      describe: (input) => ({ title: `Read reminders (${input.status ?? 'scheduled'})`, fields: [] }),
      execute: (input) => ({ reminders: reminders.list(input.status) }),
    }),

    defineTool({
      name: 'reminder_set',
      description:
        'Schedule a reminder that notifies the user at a given time, optionally repeating. ' +
        'Work out the exact date and time from what the user said before calling this.',
      input: z.strictObject({
        message: ReminderMessage,
        fireAt: DateTime,
        recurrence: Recurrence.optional(),
        todoId: Id.optional().describe('Link the reminder to an existing todo.'),
      }),
      capability: 'reminders.write',
      effect: 'write',
      baseRisk: 1,
      returnsUntrusted: false,
      describe: (input) => ({
        title: `Set reminder "${input.message}"`,
        fields: compact([
          field('When', input.fireAt),
          field('Repeats', input.recurrence),
          field('Linked todo', input.todoId),
        ]),
      }),
      execute: (input) => ({ reminder: reminders.add(input) }),
    }),

    defineTool({
      name: 'reminder_cancel',
      description: 'Cancel a scheduled reminder so it does not fire.',
      input: z.strictObject({ id: Id }),
      capability: 'reminders.write',
      effect: 'write',
      baseRisk: 1,
      returnsUntrusted: false,
      describe: (input) => ({
        title: `Cancel reminder ${named(reminders.messageOf(input.id))}`,
        fields: [],
      }),
      execute: (input) => ({ cancelled: reminders.cancel(input.id) }),
    }),
  ];
}
