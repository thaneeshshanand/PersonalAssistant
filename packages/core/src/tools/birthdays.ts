import { z } from 'zod';
import { defineTool, type AnyTool } from '../gateway/tool';
import type { BirthdayStore } from '../stores/birthdays';
import { compact, field, Id, named } from './shared';

const Name = z.string().trim().min(1).max(100);
const Month = z.number().int().min(1).max(12);
const Day = z.number().int().min(1).max(31);
const Year = z.number().int().min(1900).max(2100);
const Notes = z.string().trim().max(500);

export function createBirthdayTools(birthdays: BirthdayStore): AnyTool[] {
  return [
    defineTool({
      name: 'birthday_list',
      description:
        "List saved birthdays, soonest first, with the date of each person's next birthday and how many days away it is.",
      input: z.strictObject({
        withinDays: z
          .number()
          .int()
          .min(0)
          .max(366)
          .optional()
          .describe('Only birthdays coming up within this many days.'),
      }),
      capability: 'birthdays.read',
      effect: 'read',
      baseRisk: 0,
      returnsUntrusted: false,
      describe: (input) => ({
        title: 'Read birthdays',
        fields: compact([field('Within days', input.withinDays)]),
      }),
      execute: (input) => ({ birthdays: birthdays.list(input.withinDays) }),
    }),

    defineTool({
      name: 'birthday_add',
      description: "Save someone's birthday. The year is optional.",
      input: z.strictObject({
        name: Name,
        month: Month,
        day: Day,
        year: Year.optional().describe('Birth year, if known.'),
        notes: Notes.optional(),
      }),
      capability: 'birthdays.write',
      effect: 'write',
      baseRisk: 1,
      returnsUntrusted: false,
      describe: (input) => ({
        title: `Save birthday for ${input.name}`,
        fields: compact([
          field('Date', `${input.day}/${input.month}${input.year ? `/${input.year}` : ''} (day/month)`),
          field('Notes', input.notes),
        ]),
      }),
      execute: (input) => ({ birthday: birthdays.add(input) }),
    }),

    defineTool({
      name: 'birthday_update',
      description: 'Change a saved birthday. Pass null for year or notes to clear them.',
      input: z.strictObject({
        id: Id,
        name: Name.optional(),
        month: Month.optional(),
        day: Day.optional(),
        year: Year.nullable().optional(),
        notes: Notes.nullable().optional(),
      }),
      capability: 'birthdays.write',
      effect: 'write',
      baseRisk: 1,
      returnsUntrusted: false,
      describe: ({ id, ...changes }) => ({
        title: `Change birthday for ${named(birthdays.nameOf(id))}`,
        fields: compact([
          field('Name', changes.name),
          field('Month', changes.month),
          field('Day', changes.day),
          field('Year', changes.year === null ? '(cleared)' : changes.year),
          field('Notes', changes.notes === null ? '(cleared)' : changes.notes),
        ]),
      }),
      execute: ({ id, ...patch }) => ({ birthday: birthdays.update(id, patch) }),
    }),

    defineTool({
      name: 'birthday_delete',
      description: 'Remove a saved birthday. The user can restore it later.',
      input: z.strictObject({ id: Id }),
      capability: 'birthdays.write',
      effect: 'write',
      baseRisk: 1,
      returnsUntrusted: false,
      describe: (input) => ({
        title: `Remove birthday for ${named(birthdays.nameOf(input.id))}`,
        fields: [],
      }),
      execute: (input) => ({ removed: birthdays.remove(input.id) }),
    }),
  ];
}
