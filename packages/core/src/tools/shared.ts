import { z } from 'zod';

/** Identifiers handed out by the stores. */
export const Id = z.string().trim().min(1).max(64);

// The shapes of dates and times are shared with the screens; see the protocol.
export { DateOrDateTime, DateTime } from '@assistant/protocol';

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
