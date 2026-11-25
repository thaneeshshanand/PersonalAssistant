const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function riskLabel(risk: number): 'Low risk' | 'Medium risk' | 'High risk' {
  if (risk >= 3) return 'High risk';
  if (risk === 2) return 'Medium risk';
  return 'Low risk';
}

/** The same three levels as a word, which the stylesheet colours tags and approval cards by. */
export function riskLevel(risk: number): 'low' | 'medium' | 'high' {
  if (risk >= 3) return 'high';
  if (risk === 2) return 'medium';
  return 'low';
}

/** A short name for a model provider, for the line under a reply. */
export function engineLabel(engine: string | null): string {
  switch (engine) {
    case 'claude-subscription':
      return 'Claude';
    case 'anthropic':
      return 'Claude (API)';
    case 'openai':
      return 'OpenAI';
    case 'google':
      return 'Gemini';
    case 'fake':
      return 'Test engine';
    case null:
    case '':
      return 'No provider';
    default:
      return engine;
  }
}

/** How a reply's model was chosen, in a few words. */
export function routeSourceLabel(source: string): string {
  switch (source) {
    case 'manual':
      return 'your choice';
    case 'heuristic':
    case 'classifier':
      return 'chosen automatically';
    case 'escalation':
      return 'moved up';
    case 'handover':
      return 'handed over';
    case 'failover':
      return 'took over';
    default:
      return 'default';
  }
}

/** A due value is either a calendar day or an exact moment. */
export function formatDue(value: string): string {
  if (DATE_ONLY.test(value)) {
    return new Date(`${value}T00:00:00`).toLocaleDateString(undefined, { dateStyle: 'medium' });
  }
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function formatDay(value: string): string {
  return new Date(`${value}T00:00:00`).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'long',
  });
}

export function formatTime(value: string): string {
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "Every day at 08:00" or "Every Friday at 17:30". */
export function scheduleText(schedule: { kind: 'daily'; time: string } | { kind: 'weekly'; weekday: number; time: string }): string {
  return schedule.kind === 'daily'
    ? `Every day at ${schedule.time}`
    : `Every ${WEEKDAYS[schedule.weekday] ?? 'week'} at ${schedule.time}`;
}

/** Just the time of day. */
export function formatClock(value: string): string {
  return new Date(value).toLocaleTimeString(undefined, { timeStyle: 'short' });
}

/** Date and time, compact. */
export function formatWhen(value: string): string {
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

const pad = (part: number): string => String(part).padStart(2, '0');

/** A stored moment as the value of a date-and-time field, in this computer's own time. */
export function toLocalInput(value: string): string {
  const date = new Date(value);
  return `${toDateInput(value)}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** A stored day or moment as the value of a date field. */
export function toDateInput(value: string): string {
  if (DATE_ONLY.test(value)) return value;
  const date = new Date(value);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** What a date-and-time field holds, as a moment the core accepts. Null when the field is empty or unreadable. */
export function fromLocalInput(value: string): string | null {
  const date = new Date(value);
  return value === '' || Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** The repeat rules the screens offer. Anything else was set by the assistant and is kept as it is. */
export const REPEATS = [
  { rule: 'FREQ=DAILY', label: 'Every day' },
  { rule: 'FREQ=WEEKLY', label: 'Every week' },
  { rule: 'FREQ=MONTHLY', label: 'Every month' },
  { rule: 'FREQ=YEARLY', label: 'Every year' },
] as const;

/** A repeat rule in a few words. */
export function repeatText(rule: string): string {
  return REPEATS.find((repeat) => repeat.rule === rule)?.label.toLowerCase() ?? 'repeats';
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.';
}
