import type { TaskSchedule } from '@assistant/protocol';

/** The next time a schedule fires strictly after `after`, in local time. */
export function nextRun(schedule: TaskSchedule, after: Date): Date {
  const [hours, minutes] = schedule.time.split(':').map(Number) as [number, number];
  const onDay = (offset: number): Date =>
    new Date(after.getFullYear(), after.getMonth(), after.getDate() + offset, hours, minutes, 0, 0);

  if (schedule.kind === 'daily') {
    const today = onDay(0);
    return today.getTime() > after.getTime() ? today : onDay(1);
  }
  const daysAhead = (schedule.weekday - after.getDay() + 7) % 7;
  const thisWeek = onDay(daysAhead);
  return thisWeek.getTime() > after.getTime() ? thisWeek : onDay(daysAhead + 7);
}

/** The local calendar date of a moment, as YYYY-MM-DD. */
export function localDate(moment: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}`;
}
