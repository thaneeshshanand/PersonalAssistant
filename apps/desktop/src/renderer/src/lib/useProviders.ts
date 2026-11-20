import type { ProviderInfo } from '@assistant/protocol';
import { core } from './core';
import { useList } from './useList';

/** The model providers, in the order they are tried, kept up to date as they change. */
export function useProviders(): {
  providers: ProviderInfo[];
  checkElsewhere: boolean;
  loaded: boolean;
  error: string | null;
} {
  const state = useList<{ providers: ProviderInfo[]; checkElsewhere: boolean }>(['providers', 'routing'], async () => [
    await core.call('providers.list', {}),
  ]);
  const current = state.items[0];
  return {
    providers: current?.providers ?? [],
    checkElsewhere: current?.checkElsewhere ?? true,
    loaded: current !== undefined,
    error: state.error,
  };
}
