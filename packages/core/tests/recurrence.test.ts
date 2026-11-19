// A fixed zone with daylight saving, so the clock-change cases are the same on every machine.
process.env['TZ'] = 'Europe/Berlin';

import { describe, expect, it } from 'vitest';
import { nextOccurrence, parseRecurrence, RecurrenceError } from '../src/scheduler/recurrence';
import { nextRun } from '../src/scheduler/schedule';

/** Local wall-clock time in the test zone, written as "2026-03-28 09:00". */
const local = (text: string): Date => new Date(text.replace(' ', 'T') + ':00');
const show = (date: Date | null): string => {
  if (date === null) return 'none';
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
const next = (rule: string, from: string, after: string): string =>
  show(nextOccurrence(parseRecurrence(rule), local(from), local(after)));

describe('repeat rules: parsing', () => {
  it('reads the supported parts', () => {
    expect(parseRecurrence('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH')).toMatchObject({
      freq: 'WEEKLY',
      interval: 2,
      byDay: [1, 4],
      until: null,
    });
    expect(show(parseRecurrence('FREQ=DAILY;UNTIL=20261231').until)).toBe('2026-12-31 23:59');
  });

  it.each([
    ['FREQ=HOURLY'],
    ['FREQ=DAILY;COUNT=5'],
    ['FREQ=MONTHLY;BYMONTHDAY=1'],
    ['FREQ=DAILY;BYDAY=MO'],
    ['FREQ=WEEKLY;BYDAY=1MO'],
    ['FREQ=WEEKLY;BYDAY=XX'],
    ['FREQ=DAILY;INTERVAL=0'],
    ['FREQ=DAILY;INTERVAL=1.5'],
    ['FREQ=DAILY;UNTIL=tomorrow'],
    ['FREQ=DAILY;FREQ=WEEKLY'],
    ['INTERVAL=2'],
    ['FREQ=DAILY;'],
    ['every day'],
  ])('rejects %s', (rule) => {
    expect(() => parseRecurrence(rule)).toThrow(RecurrenceError);
  });
});

describe('repeat rules: next occurrence', () => {
  it('daily, every other day, and far in the future', () => {
    expect(next('FREQ=DAILY', '2026-03-10 09:00', '2026-03-10 09:00')).toBe('2026-03-11 09:00');
    expect(next('FREQ=DAILY', '2026-03-10 09:00', '2026-03-12 08:59')).toBe('2026-03-12 09:00');
    expect(next('FREQ=DAILY;INTERVAL=2', '2026-03-10 09:00', '2026-03-11 10:00')).toBe('2026-03-12 09:00');
    // 1 January 2031 is 1758 days after 10 March 2026, a multiple of three.
    expect(next('FREQ=DAILY;INTERVAL=3', '2026-03-10 09:00', '2031-01-01 00:00')).toBe('2031-01-01 09:00');
    expect(next('FREQ=DAILY;INTERVAL=3', '2026-03-10 09:00', '2031-01-01 09:00')).toBe('2031-01-04 09:00');
  });

  it('keeps the same clock time across both clock changes', () => {
    // Clocks go forward on 29 March 2026 and back on 25 October 2026 in this zone.
    expect(next('FREQ=DAILY', '2026-03-28 09:00', '2026-03-28 09:00')).toBe('2026-03-29 09:00');
    expect(next('FREQ=DAILY', '2026-03-28 09:00', '2026-03-29 09:00')).toBe('2026-03-30 09:00');
    expect(next('FREQ=DAILY', '2026-10-24 09:00', '2026-10-25 09:00')).toBe('2026-10-26 09:00');
    expect(next('FREQ=WEEKLY', '2026-03-23 18:30', '2026-03-23 18:30')).toBe('2026-03-30 18:30');
  });

  it('weekly on the same weekday, and every second week', () => {
    expect(next('FREQ=WEEKLY', '2026-03-10 09:00', '2026-03-10 09:00')).toBe('2026-03-17 09:00');
    expect(next('FREQ=WEEKLY;INTERVAL=2', '2026-03-10 09:00', '2026-03-18 00:00')).toBe('2026-03-24 09:00');
  });

  it('weekly on named weekdays', () => {
    // 10 March 2026 is a Tuesday.
    const rule = 'FREQ=WEEKLY;BYDAY=TU,FR';
    expect(next(rule, '2026-03-10 09:00', '2026-03-10 09:00')).toBe('2026-03-13 09:00');
    expect(next(rule, '2026-03-10 09:00', '2026-03-13 09:00')).toBe('2026-03-17 09:00');
    expect(next('FREQ=WEEKLY;BYDAY=MO', '2026-03-10 09:00', '2026-03-10 09:00')).toBe('2026-03-16 09:00');
    expect(next('FREQ=WEEKLY;BYDAY=SU', '2026-03-10 09:00', '2026-03-10 09:00')).toBe('2026-03-15 09:00');
  });

  it('every second week on named weekdays stays in step from any occurrence', () => {
    const rule = 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,FR';
    expect(next(rule, '2026-03-10 09:00', '2026-03-10 09:00')).toBe('2026-03-13 09:00');
    expect(next(rule, '2026-03-10 09:00', '2026-03-13 09:00')).toBe('2026-03-24 09:00');
    // Starting again from a later occurrence gives the same series.
    expect(next(rule, '2026-03-13 09:00', '2026-03-13 09:00')).toBe('2026-03-24 09:00');
    expect(next(rule, '2026-03-24 09:00', '2026-03-24 09:00')).toBe('2026-03-27 09:00');
  });

  it('monthly skips months that lack the day', () => {
    expect(next('FREQ=MONTHLY', '2026-01-15 08:00', '2026-01-15 08:00')).toBe('2026-02-15 08:00');
    expect(next('FREQ=MONTHLY', '2026-01-31 08:00', '2026-01-31 08:00')).toBe('2026-03-31 08:00');
    expect(next('FREQ=MONTHLY', '2026-01-31 08:00', '2026-03-31 08:00')).toBe('2026-05-31 08:00');
    expect(next('FREQ=MONTHLY;INTERVAL=3', '2026-01-15 08:00', '2026-02-01 00:00')).toBe('2026-04-15 08:00');
  });

  it('yearly, including 29 February', () => {
    expect(next('FREQ=YEARLY', '2026-06-01 12:00', '2026-06-01 12:00')).toBe('2027-06-01 12:00');
    expect(next('FREQ=YEARLY', '2024-02-29 12:00', '2024-02-29 12:00')).toBe('2028-02-29 12:00');
  });

  it('ends at UNTIL', () => {
    expect(next('FREQ=DAILY;UNTIL=20260312', '2026-03-10 09:00', '2026-03-11 09:00')).toBe('2026-03-12 09:00');
    expect(next('FREQ=DAILY;UNTIL=20260312', '2026-03-10 09:00', '2026-03-12 09:00')).toBe('none');
    expect(next('FREQ=WEEKLY;BYDAY=TU,FR;UNTIL=20260313', '2026-03-10 09:00', '2026-03-13 09:00')).toBe('none');
  });

  it('never returns a time before the first occurrence', () => {
    expect(next('FREQ=WEEKLY;BYDAY=MO,FR', '2026-03-11 09:00', '2026-03-01 00:00')).toBe('2026-03-13 09:00');
    expect(next('FREQ=DAILY', '2026-03-10 09:00', '2026-01-01 00:00')).toBe('2026-03-10 09:00');
  });
});

describe('task schedules', () => {
  it('daily: later today if the time has not passed, otherwise tomorrow', () => {
    expect(show(nextRun({ kind: 'daily', time: '08:00' }, local('2026-03-10 07:59')))).toBe('2026-03-10 08:00');
    expect(show(nextRun({ kind: 'daily', time: '08:00' }, local('2026-03-10 08:00')))).toBe('2026-03-11 08:00');
    expect(show(nextRun({ kind: 'daily', time: '08:00' }, local('2026-03-28 12:00')))).toBe('2026-03-29 08:00');
  });

  it('weekly: the next matching weekday', () => {
    // 10 March 2026 is a Tuesday (weekday 2).
    expect(show(nextRun({ kind: 'weekly', weekday: 2, time: '18:00' }, local('2026-03-10 09:00')))).toBe('2026-03-10 18:00');
    expect(show(nextRun({ kind: 'weekly', weekday: 2, time: '18:00' }, local('2026-03-10 18:00')))).toBe('2026-03-17 18:00');
    expect(show(nextRun({ kind: 'weekly', weekday: 0, time: '10:00' }, local('2026-03-10 09:00')))).toBe('2026-03-15 10:00');
  });
});
