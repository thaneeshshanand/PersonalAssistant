import { useCallback, useEffect, useState } from 'react';
import type { EventPayload } from '@assistant/protocol';
import { useCoreEvent } from './events';
import { errorMessage } from './format';

type ChangeKind = EventPayload<'data.changed'>['kind'];

export interface ListState<T> {
  items: T[];
  loading: boolean;
  error: string | null;
  reload(): void;
}

/** Loads a list from the core and reloads it whenever the core says that kind of data changed. */
export function useList<T>(kind: ChangeKind, load: () => Promise<T[]>): ListState<T> {
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // `load` is recreated by callers on every render; only `kind` decides identity.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reload = useCallback((): void => {
    load()
      .then((next) => {
        setItems(next);
        setError(null);
      })
      .catch((cause: unknown) => setError(errorMessage(cause)))
      .finally(() => setLoading(false));
  }, [kind]);

  useEffect(reload, [reload]);
  useCoreEvent('data.changed', (change) => {
    if (change.kind === kind) reload();
  });

  return { items, loading, error, reload };
}
