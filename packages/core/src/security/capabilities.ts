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
];

const byId = new Map(CAPABILITIES.map((capability) => [capability.id, capability]));

export function capabilityInfo(id: CapabilityId): CapabilityInfo {
  const info = byId.get(id);
  if (!info) throw new Error(`Unknown capability "${id}"`);
  return info;
}
