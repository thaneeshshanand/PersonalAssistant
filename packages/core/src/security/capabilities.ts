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
  /**
   * True when what its tools return is covered by the provider setting
   * "calendar and file content": content the user keeps outside this app,
   * which goes only to a model provider they have allowed to see it. It is
   * required, so that a capability cannot be added without deciding this.
   */
  privateContent: boolean;
}

export const CAPABILITIES: readonly CapabilityInfo[] = [
  {
    id: 'todos.read',
    group: 'Tasks & reminders',
    label: 'Todos: read',
    description: 'See the items on your todo list.',
    risk: 'low',
    defaultState: 'auto',
    privateContent: false,
  },
  {
    id: 'todos.write',
    group: 'Tasks & reminders',
    label: 'Todos: add and change',
    description: 'Add, edit, complete and remove todo items. Removed items can be restored.',
    risk: 'low',
    defaultState: 'auto',
    privateContent: false,
  },
  {
    id: 'reminders.read',
    group: 'Tasks & reminders',
    label: 'Reminders: read',
    description: 'See the reminders that are scheduled.',
    risk: 'low',
    defaultState: 'auto',
    privateContent: false,
  },
  {
    id: 'reminders.write',
    group: 'Tasks & reminders',
    label: 'Reminders: set and cancel',
    description: 'Schedule new reminders and cancel existing ones.',
    risk: 'low',
    defaultState: 'auto',
    privateContent: false,
  },
  {
    id: 'birthdays.read',
    group: 'Birthdays',
    label: 'Birthdays: read',
    description: 'See the birthdays you have saved.',
    risk: 'low',
    defaultState: 'auto',
    privateContent: false,
  },
  {
    id: 'birthdays.write',
    group: 'Birthdays',
    label: 'Birthdays: add and change',
    description: 'Add, edit and remove saved birthdays. Removed entries can be restored.',
    risk: 'low',
    defaultState: 'auto',
    privateContent: false,
  },
  {
    id: 'notes.read',
    group: 'Notes',
    label: 'Notes: read',
    description: 'See your notes. The text of a note is handled as outside content.',
    risk: 'low',
    defaultState: 'auto',
    // A note is written and kept inside this app, like a todo (D-127).
    privateContent: false,
  },
  {
    id: 'notes.write',
    group: 'Notes',
    label: 'Notes: add and change',
    description: 'Add notes, add lines to them, rename and remove them. Replacing the text of a note always asks.',
    risk: 'low',
    defaultState: 'auto',
    privateContent: false,
  },
  {
    id: 'files.read',
    group: 'Files',
    label: 'Files: read',
    description: 'List and read text files in the workspace and in folders you have shared.',
    risk: 'medium',
    defaultState: 'off',
    privateContent: true,
  },
  {
    id: 'files.write',
    group: 'Files',
    label: 'Files: create and change',
    description:
      'Create documents in the workspace. Replacing or moving a file, or writing in another shared folder, asks first.',
    risk: 'medium',
    defaultState: 'off',
    privateContent: true,
  },
  {
    id: 'files.delete',
    group: 'Files',
    label: 'Files: move to Trash',
    description: 'Move files to the Trash. Always asks first.',
    risk: 'high',
    defaultState: 'off',
    privateContent: true,
  },
  {
    id: 'calendar.read',
    group: 'Calendar',
    label: 'Calendar: read',
    description: 'See the events on your Google Calendar and find free time. Needs a connected calendar.',
    risk: 'low',
    defaultState: 'auto',
    privateContent: true,
  },
  {
    id: 'calendar.write',
    group: 'Calendar',
    label: 'Calendar: add and change events',
    description:
      'Add events and change their time, place or notes. Asks first; you can choose to always allow one kind of change. Nobody is emailed.',
    risk: 'medium',
    defaultState: 'auto',
    privateContent: true,
  },
  {
    id: 'calendar.delete',
    group: 'Calendar',
    label: 'Calendar: delete events',
    description: 'Delete events. Always asks first.',
    risk: 'high',
    defaultState: 'auto',
    privateContent: true,
  },
  {
    id: 'calendar.invite',
    group: 'Calendar',
    label: 'Calendar: invite other people',
    description: 'Add people to an event, which makes Google email them an invitation. Always asks first.',
    risk: 'high',
    defaultState: 'off',
    privateContent: true,
  },
  {
    id: 'memory.read',
    group: 'Memory',
    label: 'Memory: use',
    description: 'Keep what it has saved about you in mind in every conversation. Set to Ask, it must ask before looking.',
    risk: 'low',
    defaultState: 'auto',
    privateContent: false,
  },
  {
    id: 'memory.write',
    group: 'Memory',
    label: 'Memory: save and change',
    description:
      'Save, correct and take out things it remembers about you. Asks first after reading outside content. You can review and erase everything on the Memory screen.',
    risk: 'medium',
    defaultState: 'auto',
    privateContent: false,
  },
];

const byId = new Map(CAPABILITIES.map((capability) => [capability.id, capability]));

/**
 * Whether using a capability brings private content (see `privateContent`)
 * into a conversation. Such content goes only to a model provider the user
 * has allowed to see it. A capability this catalogue does not know is treated
 * as private, which is the stricter answer.
 */
export function holdsPrivateContent(id: CapabilityId): boolean {
  return byId.get(id)?.privateContent ?? true;
}

export function capabilityInfo(id: CapabilityId): CapabilityInfo {
  const info = byId.get(id);
  if (!info) throw new Error(`Unknown capability "${id}"`);
  return info;
}
