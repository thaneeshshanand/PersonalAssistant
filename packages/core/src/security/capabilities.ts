import type { CapabilityId, CapabilityState } from '@assistant/protocol';

/**
 * The fixed catalogue of things the agent can be allowed to do. A capability
 * that is not listed here does not exist; nothing the agent says can add one.
 */
export interface CapabilityInfo {
  id: CapabilityId;
  group: string;
  label: string;
  description: string;
  risk: 'low' | 'medium' | 'high';
  defaultState: CapabilityState;
}

export const CAPABILITIES: readonly CapabilityInfo[] = [
  {
    id: 'todos.read',
    group: 'Tasks & reminders',
    label: 'Todos: read',
    description: 'See the items on your todo list.',
    risk: 'low',
    defaultState: 'auto',
  },
  {
    id: 'todos.write',
    group: 'Tasks & reminders',
    label: 'Todos: add and change',
    description: 'Add, edit, complete and remove todo items. Removed items can be restored.',
    risk: 'low',
    defaultState: 'auto',
  },
  {
    id: 'reminders.read',
    group: 'Tasks & reminders',
    label: 'Reminders: read',
    description: 'See the reminders that are scheduled.',
    risk: 'low',
    defaultState: 'auto',
  },
  {
    id: 'reminders.write',
    group: 'Tasks & reminders',
    label: 'Reminders: set and cancel',
    description: 'Schedule new reminders and cancel existing ones.',
    risk: 'low',
    defaultState: 'auto',
  },
  {
    id: 'birthdays.read',
    group: 'Birthdays',
    label: 'Birthdays: read',
    description: 'See the birthdays you have saved.',
    risk: 'low',
    defaultState: 'auto',
  },
  {
    id: 'birthdays.write',
    group: 'Birthdays',
    label: 'Birthdays: add and change',
    description: 'Add, edit and remove saved birthdays. Removed entries can be restored.',
    risk: 'low',
    defaultState: 'auto',
  },
  {
    id: 'files.read',
    group: 'Files',
    label: 'Files: read',
    description: 'List and read text files in the workspace and in folders you have shared.',
    risk: 'medium',
    defaultState: 'off',
  },
  {
    id: 'files.write',
    group: 'Files',
    label: 'Files: create and change',
    description:
      'Create documents in the workspace. Replacing or moving a file, or writing in another shared folder, asks first.',
    risk: 'medium',
    defaultState: 'off',
  },
  {
    id: 'files.delete',
    group: 'Files',
    label: 'Files: move to Trash',
    description: 'Move files to the Trash. Always asks first.',
    risk: 'high',
    defaultState: 'off',
  },
  {
    id: 'calendar.read',
    group: 'Calendar',
    label: 'Calendar: read',
    description: 'See the events on your Google Calendar and find free time. Needs a connected calendar.',
    risk: 'low',
    defaultState: 'auto',
  },
  {
    id: 'calendar.write',
    group: 'Calendar',
    label: 'Calendar: add and change events',
    description:
      'Add events and change their time, place or notes. Asks first; you can choose to always allow one kind of change. Nobody is emailed.',
    risk: 'medium',
    defaultState: 'auto',
  },
  {
    id: 'calendar.delete',
    group: 'Calendar',
    label: 'Calendar: delete events',
    description: 'Delete events. Always asks first.',
    risk: 'high',
    defaultState: 'auto',
  },
  {
    id: 'calendar.invite',
    group: 'Calendar',
    label: 'Calendar: invite other people',
    description: 'Add people to an event, which makes Google email them an invitation. Always asks first.',
    risk: 'high',
    defaultState: 'off',
  },
  {
    id: 'memory.read',
    group: 'Memory',
    label: 'Memory: use',
    description: 'Keep what it has saved about you in mind in every conversation. Set to Ask, it must ask before looking.',
    risk: 'low',
    defaultState: 'auto',
  },
  {
    id: 'memory.write',
    group: 'Memory',
    label: 'Memory: save and change',
    description:
      'Save, correct and take out things it remembers about you. Asks first after reading outside content. You can review and erase everything on the Memory screen.',
    risk: 'medium',
    defaultState: 'auto',
  },
];

const byId = new Map(CAPABILITIES.map((capability) => [capability.id, capability]));

/**
 * Whether using a capability brings calendar or file content into a
 * conversation. Such content goes only to a model provider the user has
 * allowed to see it.
 */
export function holdsPrivateContent(id: CapabilityId): boolean {
  return id.startsWith('calendar.') || id.startsWith('files.');
}

export function capabilityInfo(id: CapabilityId): CapabilityInfo {
  const info = byId.get(id);
  if (!info) throw new Error(`Unknown capability "${id}"`);
  return info;
}
