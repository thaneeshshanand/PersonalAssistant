import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  api,
  createDispatcher,
  type EventPayload,
  type EventTopic,
  type RpcHandler,
  type SystemStatus,
} from '@assistant/protocol';
import { ChatService } from './agent/chat';
import { DATABASE_CIPHER, openDatabase } from './db/client';
import { createDb } from './db/drizzle';
import { migrate } from './db/migrate';
import { migrations } from './db/migrations.generated';
import { ClaudeSubscriptionEngine, type ClaudeAuth } from './engines/claude-subscription';
import type { AgentEngine } from './engines/engine';
import { ToolGateway } from './gateway/gateway';
import { systemClock, type Clock, type SecretStore } from './ports';
import { AclStore } from './security/acl';
import { ApprovalBroker } from './security/approvals';
import { AuditLog } from './security/audit';
import { BirthdayStore } from './stores/birthdays';
import { ReminderStore } from './stores/reminders';
import { TodoStore } from './stores/todos';
import { createBirthdayTools } from './tools/birthdays';
import { createReminderTools } from './tools/reminders';
import { createTodoTools } from './tools/todos';
import { CORE_VERSION } from './version';

const DATABASE_FILE = 'assistant.db';
const DATABASE_KEY_NAME = 'db.key';
const CLAUDE_TOKEN_NAME = 'claude.oauth-token';

export type CoreEventSink = <T extends EventTopic>(topic: T, payload: EventPayload<T>) => void;

export interface CoreOptions {
  /** Directory the core owns. Created with owner-only access if missing. */
  dataDir: string;
  appVersion: string;
  secrets: SecretStore;
  clock?: Clock;
  /** Receives events destined for clients. */
  emit?: CoreEventSink;
  /** Defaults to the Claude subscription engine. Tests pass a scripted one. */
  engine?: AgentEngine;
  /** How long an approval request waits for an answer. */
  approvalTimeoutMs?: number;
}

export interface Core {
  /** Serves the public API. Hand this to an RpcPeer. */
  readonly handleRequest: RpcHandler;
  status(): SystemStatus;
  close(): void;
}

/** Raised when a database is present but the key that unlocks it is not. */
export class MissingDatabaseKeyError extends Error {
  constructor() {
    super(
      'A database exists but its encryption key is missing from the secret store. ' +
        'Refusing to start rather than create a new key that could not read it.',
    );
    this.name = 'MissingDatabaseKeyError';
  }
}

export async function createCore(options: CoreOptions): Promise<Core> {
  const clock = options.clock ?? systemClock;
  const emit: CoreEventSink = options.emit ?? (() => {});
  const startedAt = clock.now().toISOString();
  const onInternalError = (error: unknown, context: string): void => {
    console.error(`[core] ${context}:`, error);
  };

  mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
  const databasePath = join(options.dataDir, DATABASE_FILE);
  const keyHex = await resolveDatabaseKey(options.secrets, databasePath);
  const sqlite = openDatabase({ path: databasePath, keyHex });
  const schemaVersion = migrate(sqlite, migrations, () => clock.now());
  const db = createDb(sqlite);

  const changed = (kind: EventPayload<'data.changed'>['kind']) => (): void =>
    emit('data.changed', { kind });

  const acl = new AclStore(db, clock);
  const audit = new AuditLog(db, clock, changed('activity'));
  const approvals = new ApprovalBroker(
    clock,
    {
      requested: (request) => emit('approval.requested', request),
      resolved: (id, outcome) => emit('approval.resolved', { id, outcome }),
    },
    options.approvalTimeoutMs,
  );

  const todos = new TodoStore(db, clock, changed('todos'));
  const reminders = new ReminderStore(db, clock, changed('reminders'));
  const birthdays = new BirthdayStore(db, clock, changed('birthdays'));

  const gateway = new ToolGateway({
    tools: [
      ...createTodoTools(todos),
      ...createReminderTools(reminders),
      ...createBirthdayTools(birthdays),
    ],
    acl,
    audit,
    approvals,
    onInternalError,
  });

  const engine =
    options.engine ??
    new ClaudeSubscriptionEngine({
      workDir: join(options.dataDir, 'engine-workdir'),
      resolveAuth: () => resolveClaudeAuth(options.secrets, options.dataDir),
      onInternalError,
    });

  const chat = new ChatService({
    db,
    clock,
    engine,
    gateway,
    acl,
    emit: (event) => emit('chat.event', event),
    onInternalError,
  });

  const status = (): SystemStatus => ({
    appVersion: options.appVersion,
    coreVersion: CORE_VERSION,
    startedAt,
    database: { encrypted: true, cipher: DATABASE_CIPHER, schemaVersion },
    runtime: { node: process.versions.node, platform: process.platform },
    agent: {
      engine: engine.id,
      defaultModel: engine.defaultModel,
      defaultEffort: engine.defaultEffort,
      paused: acl.paused(),
    },
  });

  // Everything below is reachable by clients only. None of it is exposed to
  // the agent as a tool, which is what keeps the agent from approving its own
  // actions or widening its own permissions.
  const handleRequest = createDispatcher(api, {
    'system.status': () => status(),

    'chat.send': (params) => chat.send(params),
    'chat.cancel': ({ turnId }) => {
      chat.cancel(turnId);
      return null;
    },
    'chat.history': ({ conversationId }) => ({ messages: chat.history(conversationId) }),
    'chat.conversations': () => ({ conversations: chat.conversations() }),

    'approvals.pending': () => ({ approvals: approvals.pending() }),
    'approvals.resolve': ({ id, decision }) => ({ resolved: approvals.resolve(id, decision) }),

    'todos.list': ({ status: filter }) => ({ todos: todos.list({ status: filter ?? 'all' }) }),
    'todos.setDone': ({ id, done }) => {
      const todo = todos.update(id, { status: done ? 'done' : 'open' });
      audit.append({
        kind: 'user.todo',
        actor: 'user',
        data: { id, action: done ? 'marked done' : 'reopened', title: todo.title },
      });
      return todo;
    },
    'reminders.list': () => ({ reminders: reminders.list('all') }),
    'birthdays.list': () => ({ birthdays: birthdays.list() }),

    'permissions.list': () => ({ capabilities: acl.list(), paused: acl.paused() }),
    'permissions.set': ({ id, state }) => {
      const previous = acl.state(id);
      const capability = acl.setState(id, state);
      audit.append({
        kind: 'permission.changed',
        actor: 'user',
        data: { capability: id, from: previous, to: state },
      });
      emit('data.changed', { kind: 'permissions' });
      return capability;
    },
    'agent.setPaused': ({ paused }) => {
      acl.setPaused(paused);
      if (paused) chat.cancelAll();
      audit.append({ kind: paused ? 'agent.paused' : 'agent.resumed', actor: 'user', data: {} });
      emit('agent.paused', { paused });
      return { paused };
    },

    'activity.list': ({ limit, beforeSeq }) => ({ entries: audit.list(limit ?? 100, beforeSeq) }),
    'activity.verify': () => audit.verify(),
  });

  return {
    handleRequest,
    status,
    close: () => {
      chat.cancelAll();
      sqlite.close();
    },
  };
}

async function resolveDatabaseKey(secrets: SecretStore, databasePath: string): Promise<string> {
  const existing = await secrets.get(DATABASE_KEY_NAME);
  if (existing) return existing;
  if (existsSync(databasePath)) throw new MissingDatabaseKeyError();
  const keyHex = randomBytes(32).toString('hex');
  await secrets.set(DATABASE_KEY_NAME, keyHex);
  return keyHex;
}

/**
 * A dedicated token, when one has been stored, runs Claude in a config
 * directory that belongs to this app alone. Without one, the Claude login
 * already on this machine is used.
 */
async function resolveClaudeAuth(secrets: SecretStore, dataDir: string): Promise<ClaudeAuth> {
  const token = await secrets.get(CLAUDE_TOKEN_NAME);
  if (!token) return { kind: 'existing-login' };
  const configDir = join(dataDir, 'claude-config');
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  return { kind: 'token', token, configDir };
}
