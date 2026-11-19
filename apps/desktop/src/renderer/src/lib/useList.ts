import { useCallback, useEffect, useRef, useState } from 'react';
import type { EventPayload } from '@assistant/protocol';
import { useCoreEvent } from './events';
import { errorMessage } from './format';

export type ChangeKind = EventPayload<'data.changed'>['kind'];

export interface ListState<T> {
  items: T[];
  loading: boolean;
  error: string | null;
  reload(): void;
}

/**
 * Loads a list from the core and reloads it whenever the core says one of the
 * given kinds of data changed.
 */
export function useList<T>(kinds: ChangeKind | ChangeKind[], load: () => Promise<T[]>): ListState<T> {
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const watched = Array.isArray(kinds) ? kinds : [kinds];
  const key = watched.join(',');
  // Callers pass a new `load` on every render. Keeping the latest one here lets
  // `reload` stay the same function while never calling a stale loader.
  const latest = useRef(load);
  latest.current = load;

  const reload = useCallback((): void => {
    latest
      .current()
      .then((next) => {
        setItems(next);
        setError(null);
      })
      .catch((cause: unknown) => setError(errorMessage(cause)))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(reload, [reload]);
  useCoreEvent('data.changed', (change) => {
    if (watched.includes(change.kind)) reload();
  });

  return { items, loading, error, reload };
}
