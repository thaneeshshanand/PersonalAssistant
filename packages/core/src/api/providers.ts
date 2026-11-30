import type { ChatService } from '../agent/chat';
import type { ProviderRegistry } from '../agent/providers';
import type { AuditLog } from '../security/audit';
import { userLog, type Area } from './handlers';
import { providing } from './refusing';

/** How many days of use are counted when the screen does not say. */
const DEFAULT_USAGE_DAYS = 30;

/** Who may answer, with which model for each kind of request, and how much each has been used. */
export function providerHandlers(deps: {
  providers: ProviderRegistry;
  chat: ChatService;
  audit: AuditLog;
  /** Tells clients the models on offer may have changed. */
  routingChanged(): void;
}): Area<'providers'> & Area<'routing'> & Area<'usage'> {
  const { providers, chat, routingChanged } = deps;
  const log = userLog(deps.audit);
  return {
    'providers.list': () => ({ providers: providers.list(), checkElsewhere: providers.checkElsewhere() }),
    'providers.update': async ({ id, enabled, privateContent }) => {
      const before = await providing(() => providers.info(id));
      const after = await providing(() => providers.update(id, { enabled, privateContent }));
      log('provider.changed', {
        provider: after.label,
        ...(enabled === undefined || before.enabled === enabled ? {} : { enabled }),
        ...(privateContent === undefined || before.privateContent === privateContent ? {} : { privateContent }),
      });
      return after;
    },
    'providers.move': async ({ id, direction }) => {
      const list = await providing(() => providers.move(id, direction));
      log('provider.order', { order: list.map((provider) => provider.label) });
      return { providers: list };
    },
    // The log records that a key was saved or removed, never the key.
    'providers.setKey': async ({ id, key }) => {
      const info = await providing(() => providers.setKey(id, key));
      log('provider.key', { provider: info.label, action: 'saved' });
      routingChanged();
      return info;
    },
    'providers.clearKey': async ({ id }) => {
      const info = await providing(() => providers.clearKey(id));
      log('provider.key', { provider: info.label, action: 'removed' });
      return info;
    },
    'providers.models': async ({ id }) => ({ models: await providing(() => providers.models(id)) }),
    'providers.setCheckElsewhere': ({ enabled }) => {
      log('provider.check', { elsewhere: enabled });
      return { checkElsewhere: providers.setCheckElsewhere(enabled) };
    },

    'routing.get': async ({ provider }) => ({ provider, table: await providing(() => providers.entries(provider)) }),
    'routing.set': async ({ provider, tier, model, effort }) => {
      const table = await providing(() => providers.setRoute(provider, tier, model, effort));
      log('routing.changed', { provider: providers.label(provider), tier, model, effort });
      routingChanged();
      return { table };
    },
    'routing.reset': async ({ provider }) => {
      const table = await providing(() => providers.resetRoutes(provider));
      log('routing.reset', { provider: providers.label(provider) });
      routingChanged();
      return { table };
    },
    'usage.summary': ({ days }) => ({
      days: days ?? DEFAULT_USAGE_DAYS,
      rows: chat.usage(days ?? DEFAULT_USAGE_DAYS),
    }),
  };
}
