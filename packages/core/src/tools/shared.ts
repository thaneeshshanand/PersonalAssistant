import { z } from 'zod';

/** Identifiers handed out by the stores. */
export const Id = z.string().trim().min(1).max(64);

/** A moment in time. The offset is required so there is no guessing about time zones. */
export const DateTime = z.iso
  .datetime({ offset: true })
  .describe('ISO 8601 date-time with a UTC offset, for example 2026-03-14T09:30:00+01:00.');

/** Either a calendar day or an exact moment. */
export const DateOrDateTime = z
  .union([z.iso.date(), z.iso.datetime({ offset: true })])
  .describe(
    'Either a calendar date (YYYY-MM-DD) or an ISO 8601 date-time with a UTC offset ' +
      '(for example 2026-03-14T09:30:00+01:00).',
  );

/** One labelled line on an approval card; null when there is nothing to show. */
export function field(
  label: string,
  value: string | number | null | undefined,
): { label: string; value: string } | null {
  if (value === undefined || value === null || value === '') return null;
  return { label, value: String(value) };
}

/** Quotes an item's stored name, or says plainly that the id matches nothing. */
export function named(name: string | null): string {
  return name === null ? '(unknown item)' : `"${name}"`;
}

export function compact<T>(items: Array<T | null>): T[] {
  return items.filter((item): item is T => item !== null);
}
