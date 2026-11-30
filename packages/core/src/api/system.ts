import { RpcError, type SystemStatus } from '@assistant/protocol';
import type { ChatService } from '../agent/chat';
import type { ProviderRegistry } from '../agent/providers';
import type { SecretStore } from '../ports';
import type { Scheduler } from '../scheduler/scheduler';
import type { AuditLog } from '../security/audit';
import { userLog, type Area } from './handlers';

/** Where a dedicated Claude token is kept in the secret store, when the user has saved one. */
export const CLAUDE_TOKEN_NAME = 'claude.oauth-token';
/** How many log entries are listed when the screen does not say. */
const DEFAULT_ACTIVITY_LISTED = 100;

/** The chat itself, the core's own state, the activity log and how Claude is signed in. */
export function systemHandlers(deps: {
  status(): SystemStatus;
  chat: ChatService;
  providers: ProviderRegistry;
  scheduler: Scheduler;
  audit: AuditLog;
  secrets: SecretStore;
}): Area<'system'> & Area<'chat'> & Area<'activity'> & Area<'claude'> {
  const { chat, providers, scheduler, audit, secrets } = deps;
  const log = userLog(audit);
  // The token itself is never handed back: a client learns only which way Claude is signed in.
  const claudeAuthState = async (): Promise<{ mode: 'login' | 'token' }> => ({
    mode: (await secrets.get(CLAUDE_TOKEN_NAME)) ? 'token' : 'login',
  });

  return {
    'system.status': () => deps.status(),
    'system.wake': () => {
      void scheduler.tick();
      return null;
    },

    'chat.send': (params) => {
      if (params.provider !== undefined && !providers.list().some((provider) => provider.id === params.provider)) {
        throw new RpcError('not_found', 'That model provider does not exist.');
      }
      return chat.send(params);
    },
    'chat.cancel': ({ turnId }) => {
      chat.cancel(turnId);
      return null;
    },
    'chat.settle': ({ turnId }) => {
      chat.settle(turnId);
      return null;
    },
    'chat.history': ({ conversationId }) => ({ messages: chat.history(conversationId) }),
    'chat.conversations': () => ({ conversations: chat.conversations() }),

    'activity.list': ({ limit, beforeSeq }) => ({
      entries: audit.list(limit ?? DEFAULT_ACTIVITY_LISTED, beforeSeq),
    }),
    'activity.verify': () => audit.verify(),

    'claude.auth.get': async () => claudeAuthState(),
    'claude.auth.setToken': async ({ token }) => {
      await secrets.set(CLAUDE_TOKEN_NAME, token);
      log('claude.auth', { mode: 'token' });
      return claudeAuthState();
    },
    'claude.auth.clearToken': async () => {
      await secrets.delete(CLAUDE_TOKEN_NAME);
      log('claude.auth', { mode: 'login' });
      return claudeAuthState();
    },
  };
}
