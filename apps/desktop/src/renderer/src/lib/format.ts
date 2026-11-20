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

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.';
}
