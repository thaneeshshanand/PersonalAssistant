import { MS_PER_DAY } from '../time';

/**
 * Repeat rules for reminders: a deliberately small subset of iCalendar RRULE.
 *
 * Occurrences are worked out in local wall-clock time, so "every day at 9:00"
 * stays at 9:00 when the clocks change. Anything outside the supported subset
 * is rejected up front rather than silently misread.
 */

export interface Recurrence {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  /** Weekdays for a weekly rule (0 is Sunday). Empty means the weekday of the first occurrence. */
  byDay: number[];
  /** Last moment an occurrence may fall on, or null for no end. */
  until: Date | null;
}

export class RecurrenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecurrenceError';
  }
}

const WEEKDAYS: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const SEARCH_LIMIT = 5000;

export function parseRecurrence(rule: string): Recurrence {
  const parts = new Map<string, string>();
  for (const part of rule.trim().split(';')) {
    const [key, value, ...rest] = part.split('=');
    if (!key || value === undefined || value === '' || rest.length > 0 || parts.has(key)) {
      throw new RecurrenceError('That repeat rule is not written correctly.');
    }
    parts.set(key, value);
  }

  const freq = parts.get('FREQ');
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') {
    throw new RecurrenceError('A repeat rule needs FREQ set to DAILY, WEEKLY, MONTHLY or YEARLY.');
  }
  for (const key of parts.keys()) {
    if (!['FREQ', 'INTERVAL', 'BYDAY', 'UNTIL'].includes(key)) {
      throw new RecurrenceError(
        `"${key}" is not supported in a repeat rule. Use FREQ, INTERVAL, BYDAY (weekly only) and UNTIL.`,
      );
    }
  }

  let interval = 1;
  const rawInterval = parts.get('INTERVAL');
  if (rawInterval !== undefined) {
    interval = Number(rawInterval);
    if (!/^\d{1,3}$/.test(rawInterval) || interval < 1) {
      throw new RecurrenceError('INTERVAL must be a whole number from 1 to 999.');
    }
  }

  let byDay: number[] = [];
  const rawByDay = parts.get('BYDAY');
  if (rawByDay !== undefined) {
    if (freq !== 'WEEKLY') throw new RecurrenceError('BYDAY is only supported with FREQ=WEEKLY.');
    byDay = rawByDay.split(',').map((code) => {
      const day = WEEKDAYS[code];
      if (day === undefined) throw new RecurrenceError(`"${code}" is not a weekday code such as MO or TH.`);
      return day;
    });
    byDay = [...new Set(byDay)];
  }

  return { freq, interval, byDay, until: parseUntil(parts.get('UNTIL')) };
}

function parseUntil(raw: string | undefined): Date | null {
  if (raw === undefined) return null;
  const match = raw.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z)?$/);
  if (!match) throw new RecurrenceError('UNTIL must look like 20261231 or 20261231T235959Z.');
  const [, year, month, day, hour, minute, second] = match.map(Number);
  const until =
    hour === undefined || Number.isNaN(hour)
      ? new Date(year!, month! - 1, day!, 23, 59, 59, 999)
      : new Date(Date.UTC(year!, month! - 1, day!, hour, minute, second));
  if (Number.isNaN(until.getTime())) throw new RecurrenceError('UNTIL is not a real date.');
  return until;
}

/**
 * The first occurrence strictly after `after`, given that `from` is one of the
 * rule's occurrences. Returns null when the rule has ended.
 */
export function nextOccurrence(rule: Recurrence, from: Date, after: Date): Date | null {
  const year = from.getFullYear();
  const month = from.getMonth();
  const day = from.getDate();
  /** A date at the same local time of day as the first occurrence. */
  const at = (y: number, m: number, d: number): Date =>
    new Date(y, m, d, from.getHours(), from.getMinutes(), from.getSeconds(), from.getMilliseconds());
  const accept = (candidate: Date): Date | null =>
    rule.until !== null && candidate.getTime() > rule.until.getTime() ? null : candidate;
  const isNext = (candidate: Date): boolean =>
    candidate.getTime() > after.getTime() && candidate.getTime() >= from.getTime();
  const elapsedDays = Math.max(0, (after.getTime() - from.getTime()) / MS_PER_DAY);

  switch (rule.freq) {
    case 'DAILY':
    case 'WEEKLY': {
      if (rule.freq === 'WEEKLY' && rule.byDay.length > 0) break;
      const step = rule.interval * (rule.freq === 'WEEKLY' ? 7 : 1);
      // Jump close to the answer, then walk; one step of slack covers clock changes.
      for (let n = Math.max(0, Math.floor(elapsedDays / step) - 1), tries = 0; tries < SEARCH_LIMIT; n++, tries++) {
        const candidate = at(year, month, day + n * step);
        if (isNext(candidate)) return accept(candidate);
      }
      return null;
    }
    case 'MONTHLY': {
      const elapsedMonths = (after.getFullYear() - year) * 12 + (after.getMonth() - month);
      const start = Math.max(0, Math.floor(elapsedMonths / rule.interval) - 1);
      for (let n = start, tries = 0; tries < SEARCH_LIMIT; n++, tries++) {
        const candidate = at(year, month + n * rule.interval, day);
        // A month without that day (the 31st, say) is skipped rather than rounded.
        if (candidate.getDate() !== day) continue;
        if (isNext(candidate)) return accept(candidate);
      }
      return null;
    }
    case 'YEARLY': {
      const start = Math.max(0, Math.floor((after.getFullYear() - year) / rule.interval) - 1);
      for (let n = start, tries = 0; tries < SEARCH_LIMIT; n++, tries++) {
        const candidate = at(year + n * rule.interval, month, day);
        // 29 February only occurs in leap years.
        if (candidate.getMonth() !== month) continue;
        if (isNext(candidate)) return accept(candidate);
      }
      return null;
    }
  }

  // Weekly on named weekdays. Weeks run Monday to Sunday, as in iCalendar.
  const sinceMonday = (from.getDay() + 6) % 7;
  const offsets = rule.byDay.map((weekday) => (weekday + 6) % 7).sort((a, b) => a - b);
  const startWeek = Math.max(0, Math.floor(elapsedDays / (7 * rule.interval)) - 1);
  for (let week = startWeek, tries = 0; tries < SEARCH_LIMIT; week++, tries++) {
    for (const offset of offsets) {
      const candidate = at(year, month, day - sinceMonday + week * 7 * rule.interval + offset);
      if (isNext(candidate)) return accept(candidate);
    }
  }
  return null;
}
