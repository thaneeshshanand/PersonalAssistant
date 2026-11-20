import type { GoogleStatus } from '@assistant/protocol';
import { core } from './core';
import { useList } from './useList';

/** The state of the Google Calendar connection, kept current as it changes. */
export function useGoogle(): { status: GoogleStatus | null; error: string | null; reload(): void } {
  const list = useList<GoogleStatus>(['google', 'calendar'], async () => [await core.call('google.status', {})]);
  return { status: list.items[0] ?? null, error: list.error, reload: list.reload };
}
