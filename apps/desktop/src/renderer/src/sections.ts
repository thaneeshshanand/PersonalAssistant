export type SectionId =
  | 'chat'
  | 'today'
  | 'todos'
  | 'notes'
  | 'reminders'
  | 'calendar'
  | 'birthdays'
  | 'automations'
  | 'activity'
  | 'memory'
  | 'permissions'
  | 'settings';

export interface Section {
  id: SectionId;
  label: string;
  /** What this screen will do, shown until it is built. */
  summary: string;
  /** Milestone that delivers it; null once it exists. */
  milestone: string | null;
}

export const sections: Section[] = [
  { id: 'chat', label: 'Chat', summary: 'Talk to the assistant and approve what it wants to do.', milestone: null },
  { id: 'today', label: 'Today', summary: 'Due todos, reminders, birthdays and your briefing for the day.', milestone: null },
  { id: 'todos', label: 'Todos', summary: 'Everything on your list, with due dates and priorities.', milestone: null },
  { id: 'notes', label: 'Notes', summary: 'A scratchpad for a few notes and lists, which can be put on your todos.', milestone: null },
  { id: 'reminders', label: 'Reminders', summary: 'Every reminder, with its time and whether it repeats.', milestone: null },
  { id: 'calendar', label: 'Calendar', summary: 'What is coming up on your Google Calendar.', milestone: null },
  { id: 'birthdays', label: 'Birthdays', summary: 'Birthdays and when you will be reminded of them.', milestone: null },
  { id: 'automations', label: 'Automations', summary: 'Scheduled tasks and actions waiting for your approval.', milestone: null },
  { id: 'activity', label: 'Activity', summary: 'A record of every action the assistant took or was refused.', milestone: null },
  { id: 'memory', label: 'Memory', summary: 'What the assistant remembers about you, with delete for each item.', milestone: null },
  { id: 'permissions', label: 'Permissions', summary: 'Switch capabilities, folder access and model providers on or off.', milestone: null },
  { id: 'settings', label: 'Settings', summary: 'System status and configuration.', milestone: null },
];
