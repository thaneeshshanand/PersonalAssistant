import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  api,
  createDispatcher,
  RpcError,
  type EventPayload,
  type EventTopic,
  type RpcHandler,
  type SystemStatus,
} from '@assistant/protocol';
import { ChatService } from './agent/chat';
import { ModelRouter } from './agent/router';
import { TaskService } from './agent/tasks';
import { DATABASE_CIPHER, openDatabase } from './db/client';
import { createDb } from './db/drizzle';
import { migrate } from './db/migrate';
import { migrations } from './db/migrations.generated';
import { ClaudeSubscriptionEngine, type ClaudeAuth } from './engines/claude-subscription';
import type { AgentEngine } from './engines/engine';
import { FileService } from './files/file-service';
import { ToolGateway } from './gateway/gateway';
import { ToolError } from './gateway/tool';
import {
  systemClock,
  type Clock,
  type FileTrash,
  type FolderPicker,
  type Notifier,
  type SecretStore,
} from './ports';
import { localDate } from './scheduler/schedule';
import { Scheduler } from './scheduler/scheduler';
import { AclStore } from './security/acl';
import { ApprovalBroker } from './security/approvals';
import { AuditLog } from './security/audit';
import { InboxStore } from './security/inbox';
import { RiskJudge } from './security/judge';
import type { PathEnvironment } from './security/paths';
import { RuleStore } from './security/rules';
import { BirthdayStore } from './stores/birthdays';
import { FolderRefused, FolderStore } from './stores/folders';
import { MemoryStore } from './stores/memory';
import { ReminderStore } from './stores/reminders';
import { TodoStore } from './stores/todos';
import { createBirthdayTools } from './tools/birthdays';
import { createFileTools } from './tools/files';
import { createMemoryTools } from './tools/memory';
import { createReminderTools } from './tools/reminders';
import { createTodoTools } from './tools/todos';
import { CORE_VERSION } from './version';

const DATABASE_FILE = 'assistant.db';
const DATABASE_KEY_NAME = 'db.key';
const CLAUDE_TOKEN_NAME = 'claude.oauth-token';
const AUDIT_HEAD_NAME = 'audit.head';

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
  /** The host's folder chooser. Without one, no folder can be shared. */
  folderPicker?: FolderPicker;
  /** The host's trash. Without one, files cannot be removed. */
  fileTrash?: FileTrash;
  /** Extra host locations that may never be shared, such as the app's own files. */
  protectedDirs?: string[];
  /** The user's home folder. Defaults to the operating system's answer. */
  home?: string;
  /** How the host tells the user something. Without one, notices are dropped. */
  notifier?: Notifier;
  /**
   * How often to look for due reminders and tasks, in milliseconds. Defaults
   * to 30 seconds. Pass null to run no timer and drive the core with `tick`.
   */
  schedulerIntervalMs?: number | null;
  /** How long a scheduled task may run before it is stopped. */
  taskRunTimeoutMs?: number;
  /** The Claude engine program, when the host ships its own copy. */
  claudeExecutable?: string;
}

export interface Core {
  /** Serves the public API. Hand this to an RpcPeer. */
  readonly handleRequest: RpcHandler;
  status(): SystemStatus;
  /** Does whatever is due right now and waits for any task it starts to finish. */
  tick(): Promise<void>;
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
  // The log's head is also recorded in the secret store, outside the database,
  // so that removing the newest entries does not go unnoticed.
  const audit = new AuditLog(db, clock, changed('activity'), {
    load: async () => parseHead(await options.secrets.get(AUDIT_HEAD_NAME)),
    save: (head) => options.secrets.set(AUDIT_HEAD_NAME, JSON.stringify(head)),
  });
  await audit.loadHead();
  const rules = new RuleStore(db, clock);
  const approvals = new ApprovalBroker(
    clock,
    {
      requested: (request) => emit('approval.requested', request),
      resolved: (id, outcome) => emit('approval.resolved', { id, outcome }),
    },
    options.approvalTimeoutMs,
  );

  // The core's own data, the user's Library and anything the host names are
  // off limits to the agent, whatever folders are shared later.
  const home = resolved(options.home ?? homedir());
  const environment: PathEnvironment = {
    home,
    protectedDirs: [options.dataDir, join(home, 'Library'), ...(options.protectedDirs ?? [])].map(resolved),
  };
  const folders = new FolderStore(db, clock, environment);
  const picker: FolderPicker = options.folderPicker ?? { pick: async () => null };
  const files = new FileService({
    roots: () => folders.roots(),
    environment,
    trash: async (path) => {
      if (!options.fileTrash) throw new ToolError('Removing files is not available here.');
      await options.fileTrash.trash(path);
    },
  });

  const todos = new TodoStore(db, clock, changed('todos'));
  const reminders = new ReminderStore(db, clock, changed('reminders'));
  const birthdays = new BirthdayStore(db, clock, changed('birthdays'));
  const memory = new MemoryStore(db, clock, changed('memory'));

  const engine =
    options.engine ??
    new ClaudeSubscriptionEngine({
      workDir: join(options.dataDir, 'engine-workdir'),
      executablePath: options.claudeExecutable,
      resolveAuth: () => resolveClaudeAuth(options.secrets, options.dataDir),
      onInternalError,
    });
  const router = new ModelRouter(db, clock, engine, onInternalError);
  // The independent check runs on the everyday model, whatever tier the request itself uses.
  const judge = new RiskJudge(engine, () => router.table().standard, onInternalError);

  const inbox = new InboxStore(db, clock, changed('inbox'));
  const gateway = new ToolGateway({
    tools: [
      ...createTodoTools(todos),
      ...createReminderTools(reminders),
      ...createBirthdayTools(birthdays),
      ...createFileTools({ files, folders, picker, home, onFoldersChanged: changed('folders') }),
      ...createMemoryTools(memory),
    ],
    acl,
    audit,
    approvals,
    rules,
    judge,
    inbox,
    onRulesChanged: changed('rules'),
    onInternalError,
  });

  const chat = new ChatService({
    db,
    clock,
    engine,
    gateway,
    router,
    acl,
    audit,
    memory,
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

  const notifier: Notifier = options.notifier ?? { show: async () => {} };
  const tasks = new TaskService({
    db,
    clock,
    engine,
    gateway,
    router,
    acl,
    audit,
    inbox,
    memory,
    notifier,
    onChanged: changed('tasks'),
    onInternalError,
    runTimeoutMs: options.taskRunTimeoutMs,
  });
  const scheduler = new Scheduler({ db, clock, reminders, birthdays, tasks, inbox, notifier, onInternalError });
  const tick = async (): Promise<void> => {
    await scheduler.tick();
    await tasks.idle();
  };
  /** Inbox items being carried out, so a double click cannot run one twice. */
  const resolving = new Set<string>();

  /** Runs something the user did directly, turning a plain failure into an error the client can show. */
  const direct = <T>(action: () => T): T => {
    try {
      return action();
    } catch (error) {
      if (error instanceof ToolError) throw new RpcError('refused', error.message);
      throw error;
    }
  };

  const claudeAuthState = async (): Promise<{ mode: 'login' | 'token' }> => ({
    mode: (await options.secrets.get(CLAUDE_TOKEN_NAME)) ? 'token' : 'login',
  });

  /** Runs a folder action, turning a refusal into an error the client can show. */
  const sharing = <T>(action: () => T): T => {
    try {
      return action();
    } catch (error) {
      if (error instanceof FolderRefused) throw new RpcError('refused', error.message);
      throw error;
    }
  };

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
    'rules.list': () => ({ rules: rules.list() }),
    'rules.revoke': ({ id }) => {
      const rule = rules.revoke(id);
      if (rule) {
        audit.append({ kind: 'rule.revoked', actor: 'user', data: { tool: rule.tool, label: rule.label } });
        emit('data.changed', { kind: 'rules' });
      }
      return null;
    },

    'folders.list': () => ({ workspace: folders.workspace(), grants: folders.grants() }),
    'folders.chooseWorkspace': async () => {
      const picked = await picker.pick({
        title: 'Choose the workspace folder for the assistant',
        startIn: folders.workspace()?.path ?? home,
      });
      if (picked === null) return { workspace: null };
      const workspace = sharing(() => folders.setWorkspace(picked));
      audit.append({ kind: 'folder.workspace', actor: 'user', data: { path: workspace.path } });
      emit('data.changed', { kind: 'folders' });
      return { workspace };
    },
    'folders.grant': async ({ mode, expiresInDays }) => {
      const picked = await picker.pick({ title: 'Choose a folder to share with the assistant', startIn: home });
      if (picked === null) return { grant: null };
      const grant = sharing(() => folders.grant(picked, mode, expiresInDays));
      audit.append({
        kind: 'folder.granted',
        actor: 'user',
        data: { path: grant.path, mode: grant.mode, expiresAt: grant.expiresAt },
      });
      emit('data.changed', { kind: 'folders' });
      return { grant };
    },
    'folders.revoke': ({ id }) => {
      const revoked = folders.revoke(id);
      if (revoked) {
        audit.append({ kind: 'folder.revoked', actor: 'user', data: { path: revoked.path } });
        emit('data.changed', { kind: 'folders' });
      }
      return null;
    },

    'todos.list': ({ status: filter }) => ({ todos: todos.list({ status: filter ?? 'all' }) }),
    'todos.setDone': ({ id, done }) => {
      const todo = direct(() => todos.update(id, { status: done ? 'done' : 'open' }));
      audit.append({
        kind: 'user.todo',
        actor: 'user',
        data: { id, action: done ? 'marked done' : 'reopened', title: todo.title },
      });
      return todo;
    },
    'reminders.list': () => ({ reminders: reminders.list('all') }),
    'reminders.snooze': ({ id, minutes }) => {
      const reminder = direct(() => reminders.snooze(id, minutes));
      audit.append({ kind: 'user.reminder', actor: 'user', data: { action: `snoozed ${minutes} min`, message: reminder.message } });
      return reminder;
    },
    'reminders.cancel': ({ id }) => {
      const reminder = direct(() => reminders.cancel(id));
      audit.append({ kind: 'user.reminder', actor: 'user', data: { action: 'cancelled', message: reminder.message } });
      return reminder;
    },

    'today.get': () => {
      const today = localDate(clock.now());
      return {
        date: today,
        todos: todos.list({ status: 'open', dueBefore: today }),
        reminders: reminders.today(),
        birthdays: birthdays.list(7),
        briefing: tasks.latestBriefing(),
        inboxCount: inbox.count(),
      };
    },

    // The log records that memory changed, never what it said, so that
    // erasing an item leaves no copy of it behind.
    'memory.list': () => ({ items: memory.active(), removed: memory.removed() }),
    'memory.add': ({ content, category }) => {
      const item = direct(() => memory.save({ content, category, source: 'user' }));
      audit.append({ kind: 'user.memory', actor: 'user', data: { action: 'added an item' } });
      return item;
    },
    'memory.update': ({ id, content }) => {
      const item = direct(() => memory.update(id, content));
      audit.append({ kind: 'user.memory', actor: 'user', data: { action: 'edited an item' } });
      return item;
    },
    'memory.delete': ({ id }) => {
      if (memory.erase(id)) audit.append({ kind: 'user.memory', actor: 'user', data: { action: 'erased an item' } });
      return null;
    },
    'memory.restore': ({ id }) => {
      const item = direct(() => memory.restore(id));
      audit.append({ kind: 'user.memory', actor: 'user', data: { action: 'restored an item' } });
      return item;
    },
    'memory.clear': () => {
      const erased = memory.eraseAll();
      audit.append({ kind: 'user.memory', actor: 'user', data: { action: 'erased everything', count: erased } });
      return { erased };
    },

    'tasks.list': () => ({ tasks: tasks.list() }),
    'tasks.save': (params) => {
      const task = tasks.save(params);
      audit.append({
        kind: 'task.saved',
        actor: 'user',
        data: { task: task.name, schedule: task.schedule, capabilities: task.capabilities, enabled: task.enabled },
      });
      return task;
    },
    'tasks.delete': ({ id }) => {
      const task = tasks.remove(id);
      audit.append({ kind: 'task.deleted', actor: 'user', data: { task: task.name } });
      return null;
    },
    'tasks.runNow': ({ id }) => ({ runId: tasks.runNow(id) }),
    'tasks.runs': ({ taskId, limit }) => ({ runs: tasks.runs(taskId, limit ?? 20) }),

    'inbox.list': () => ({ actions: inbox.list() }),
    'inbox.resolve': async ({ id, decision }) => {
      const stored = inbox.find(id);
      if (!stored || resolving.has(id)) return { outcome: 'gone' as const, detail: null };
      if (decision === 'deny') {
        inbox.resolve(id, 'denied', null);
        audit.append({ kind: 'inbox.denied', actor: 'user', data: { tool: stored.tool, task: stored.taskName } });
        return { outcome: 'denied' as const, detail: null };
      }
      resolving.add(id);
      try {
        const result = await gateway.executeApproved(stored);
        if (result.executed) {
          inbox.resolve(id, 'executed', null);
          return { outcome: 'executed' as const, detail: null };
        }
        // It stays in the inbox: the user can fix what blocked it and approve again, or decline it.
        return { outcome: 'failed' as const, detail: result.detail };
      } finally {
        resolving.delete(id);
      }
    },

    'background.get': () => scheduler.settings(),
    'background.set': (settings) => {
      const saved = scheduler.saveSettings(settings);
      audit.append({ kind: 'background.changed', actor: 'user', data: { ...saved } });
      return saved;
    },
    'system.wake': () => {
      void scheduler.tick();
      return null;
    },
    'birthdays.list': () => ({ birthdays: birthdays.list() }),

    'permissions.list': () => ({ capabilities: acl.list(), paused: acl.paused() }),
    'permissions.set': ({ id, state }) => {
      const previous = acl.state(id);
      const capability = acl.setState(id, state);
      audit.append({
        kind: 'permission.changed',
        actor: 'user',
        data: { capability: id, label: capability.label, from: previous, to: state },
      });
      emit('data.changed', { kind: 'permissions' });
      return capability;
    },
    'agent.setPaused': ({ paused }) => {
      acl.setPaused(paused);
      if (paused) {
        chat.cancelAll();
        tasks.cancelAll();
      }
      audit.append({ kind: paused ? 'agent.paused' : 'agent.resumed', actor: 'user', data: {} });
      emit('agent.paused', { paused });
      return { paused };
    },

    'routing.get': () => ({ table: router.table(), engine: engine.id }),
    'routing.set': ({ tier, model, effort }) => {
      const table = router.set(tier, model, effort);
      audit.append({ kind: 'routing.changed', actor: 'user', data: { tier, model, effort } });
      emit('data.changed', { kind: 'routing' });
      return { table };
    },
    'routing.reset': () => {
      const table = router.reset();
      audit.append({ kind: 'routing.reset', actor: 'user', data: {} });
      emit('data.changed', { kind: 'routing' });
      return { table };
    },
    'usage.summary': ({ days }) => ({ days: days ?? 30, rows: chat.usage(days ?? 30) }),

    'activity.list': ({ limit, beforeSeq }) => ({ entries: audit.list(limit ?? 100, beforeSeq) }),
    'activity.verify': () => audit.verify(),

    'claude.auth.get': async () => claudeAuthState(),
    'claude.auth.setToken': async ({ token }) => {
      await options.secrets.set(CLAUDE_TOKEN_NAME, token);
      audit.append({ kind: 'claude.auth', actor: 'user', data: { mode: 'token' } });
      return claudeAuthState();
    },
    'claude.auth.clearToken': async () => {
      await options.secrets.delete(CLAUDE_TOKEN_NAME);
      audit.append({ kind: 'claude.auth', actor: 'user', data: { mode: 'login' } });
      return claudeAuthState();
    },
  });

  const interval = options.schedulerIntervalMs === undefined ? 30_000 : options.schedulerIntervalMs;
  if (interval !== null) scheduler.start(interval);

  return {
    handleRequest,
    status,
    tick,
    close: () => {
      void audit.flushHead().catch(() => {});
      scheduler.stop();
      chat.cancelAll();
      tasks.shutdown();
      sqlite.close();
    },
  };
}

/** Reads a stored log head, treating anything malformed as absent. */
function parseHead(raw: string | null): { seq: number; hash: string } | null {
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as { seq?: unknown; hash?: unknown };
    return typeof value.seq === 'number' && typeof value.hash === 'string'
      ? { seq: value.seq, hash: value.hash }
      : null;
  } catch {
    return null;
  }
}

/** Resolves links so comparisons are made between real locations. */
function resolved(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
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
