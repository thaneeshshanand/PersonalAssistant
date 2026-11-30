import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  api,
  createDispatcher,
  isMethodOf,
  voiceApi,
  RpcError,
  type CalendarEvent,
  type EventPayload,
  type EventTopic,
  type RpcHandler,
  type SystemStatus,
} from '@assistant/protocol';
import { ChatService } from './agent/chat';
import { providerKeyName, ProviderRefused, ProviderRegistry, type ProviderSpec } from './agent/providers';
import { ModelRouter } from './agent/router';
import { TaskService } from './agent/tasks';
import { DATABASE_CIPHER, openDatabase } from './db/client';
import { createDb } from './db/drizzle';
import { migrate } from './db/migrate';
import { migrations } from './db/migrations.generated';
import { ClaudeSubscriptionEngine, type ClaudeAuth } from './engines/claude-subscription';
import type { AgentEngine } from './engines/engine';
import { NativeEngine } from './engines/native';
import { ProviderProblem, VENDORS, type ApiVendor } from './engines/vendors';
import { FileService } from './files/file-service';
import { ToolGateway } from './gateway/gateway';
import { ToolError } from './gateway/tool';
import { GoogleAccount } from './integrations/google/account';
import { GoogleCalendar } from './integrations/google/calendar';
import { GOOGLE_ENDPOINTS, type GoogleEndpoints } from './integrations/google/endpoints';
import { GoogleAuthError, type Fetch } from './integrations/google/oauth';
import {
  systemClock,
  type BrowserOpener,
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
import { Dictation } from './notes/dictation';
import { NoteStore } from './stores/notes';
import { TodoStore } from './stores/todos';
import { createBirthdayTools } from './tools/birthdays';
import { createCalendarTools } from './tools/calendar';
import { createFileTools } from './tools/files';
import { createMemoryTools } from './tools/memory';
import { createReminderTools } from './tools/reminders';
import { createNoteTools } from './tools/notes';
import { createTodoTools } from './tools/todos';
import { MS_PER_DAY } from './time';
import { CORE_VERSION } from './version';

const DATABASE_FILE = 'assistant.db';
const DATABASE_KEY_NAME = 'db.key';
const CLAUDE_TOKEN_NAME = 'claude.oauth-token';
const AUDIT_HEAD_NAME = 'audit.head';
/** How long today's events are kept before Google is asked again. */
const TODAY_EVENTS_MAX_AGE_MS = 60_000;

export type CoreEventSink = <T extends EventTopic>(topic: T, payload: EventPayload<T>) => void;

export interface CoreOptions {
  /** Directory the core owns. Created with owner-only access if missing. */
  dataDir: string;
  appVersion: string;
  secrets: SecretStore;
  clock?: Clock;
  /** Receives events destined for clients. */
  emit?: CoreEventSink;
  /** Takes the place of the Claude subscription engine. Tests pass a scripted one. */
  engine?: AgentEngine;
  /** Further scripted engines, each offered as a provider of its own. For tests. */
  extraEngines?: AgentEngine[];
  /** Where the providers reached with a key are. Tests point these at a stand-in. */
  providerEndpoints?: Partial<Record<ApiVendor, string>>;
  /** How often a model request that fails at the start is tried again. Tests pass 0 to avoid the waits. */
  providerRetries?: number;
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
  /** Shows Google's sign-in page to the user. Without one, no calendar can be connected. */
  browser?: BrowserOpener;
  /** Where Google is. Tests point this at a stand-in. */
  googleEndpoints?: GoogleEndpoints;
  fetch?: Fetch;
  /** How long a Google sign-in waits for the user to finish in the browser. */
  googleConnectTimeoutMs?: number;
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

  const notes = new NoteStore(db, clock, changed('notes'));
  const todos = new TodoStore(db, clock, changed('todos'));
  // Set once the scheduler exists: a reminder set, moved or cancelled moves its timer (D-123).
  let rearmScheduler = (): void => {};
  const remindersChanged = changed('reminders');
  const reminders = new ReminderStore(db, clock, () => {
    remindersChanged();
    rearmScheduler();
  });
  const birthdays = new BirthdayStore(db, clock, changed('birthdays'));
  const memory = new MemoryStore(db, clock, changed('memory'));

  const googleEndpoints = options.googleEndpoints ?? GOOGLE_ENDPOINTS;
  const google = new GoogleAccount({
    secrets: options.secrets,
    endpoints: googleEndpoints,
    browser: {
      open: async (url) => {
        // The only page the core ever asks to have opened is Google's sign-in page.
        if (!url.startsWith(`${googleEndpoints.authorize}?`)) throw new Error('Refusing to open an unexpected address.');
        if (!options.browser) throw new GoogleAuthError('Signing in to Google is not available here.');
        await options.browser.open(url);
      },
    },
    fetch: options.fetch ?? fetch,
    now: () => clock.now().getTime(),
    changed: changed('google'),
    ...(options.googleConnectTimeoutMs === undefined ? {} : { connectTimeoutMs: options.googleConnectTimeoutMs }),
  });
  await google.load();
  const calendar = new GoogleCalendar({
    account: google,
    endpoints: googleEndpoints,
    fetch: options.fetch ?? fetch,
    now: () => clock.now().getTime(),
  });
  /** Today's events, kept briefly so that refreshing the Today screen does not ask Google every time. */
  let todayEvents: { at: number; date: string; events: CalendarEvent[] } | null = null;
  const calendarChanged = (): void => {
    todayEvents = null;
    emit('data.changed', { kind: 'calendar' });
  };
  /** What the model is told about the calendar, which depends on whether one is connected. */
  const promptNotes = (): string[] =>
    !google.connected()
      ? ['Google Calendar is not connected. If asked about the calendar, say it can be connected under Settings.']
      : [
          'Calendar: to change or delete an event, first find it with calendar_list_events to get its id. For an all-day event give dates, with the end being its last day.',
          ...(google.canWrite() ? [] : ['The calendar is connected for reading only.']),
        ];

  const engine =
    options.engine ??
    new ClaudeSubscriptionEngine({
      workDir: join(options.dataDir, 'engine-workdir'),
      executablePath: options.claudeExecutable,
      resolveAuth: () => resolveClaudeAuth(options.secrets, options.dataDir),
      onInternalError,
    });
  // The fixed list of model providers. The first needs no key; the others are
  // reached with a key the user saves, and are switched off until then.
  const scripted = (id: string): boolean => id === 'fake' || id.startsWith('fake-');
  const keyed = (vendor: ApiVendor, label: string): ProviderSpec => ({
    id: vendor,
    label,
    kind: 'api-key',
    vendor,
    baseUrl: options.providerEndpoints?.[vendor],
    engine: new NativeEngine({
      id: vendor,
      vendor,
      baseUrl: options.providerEndpoints?.[vendor],
      resolveKey: () => options.secrets.get(providerKeyName(vendor)),
      fetch: options.fetch,
      maxRetries: options.providerRetries,
      onInternalError,
    }),
  });
  const providers = new ProviderRegistry({
    db,
    clock,
    secrets: options.secrets,
    fetch: options.fetch ?? fetch,
    changed: changed('providers'),
    specs: [
      scripted(engine.id)
        ? { id: engine.id, label: 'Test engine', kind: 'test', engine }
        : { id: engine.id, label: 'Claude (subscription)', kind: 'subscription', engine, knownModels: ['haiku', 'sonnet', 'opus'] },
      ...(options.extraEngines ?? []).map((extra): ProviderSpec => ({
        id: extra.id,
        label: `Test engine ${extra.id.replace(/^fake-/, '')}`,
        kind: 'test',
        engine: extra,
      })),
      keyed('anthropic', `Claude (${VENDORS.anthropic.name} API key)`),
      keyed('openai', VENDORS.openai.name),
      keyed('google', VENDORS.google.name),
    ],
  });
  await providers.load();
  const router = new ModelRouter(onInternalError);
  // The independent check runs on the everyday model, whatever tier the
  // request itself uses. With the setting on, a provider other than the one
  // proposing the action is asked first, and the proposer only if that fails.
  const judge = new RiskJudge(({ actingProvider, needPrivate }) => {
    const ready = providers.candidates({ needPrivate });
    const acting = ready.find((candidate) => candidate.id === actingProvider);
    const other = providers.checkElsewhere() ? ready.find((candidate) => candidate.id !== actingProvider) : undefined;
    return [other, acting]
      .filter((candidate) => candidate !== undefined)
      .map((candidate) => ({ provider: candidate.id, engine: candidate.engine, model: candidate.table.standard.model }));
  }, onInternalError);

  // Dictation runs on the everyday model of whichever provider would answer a chat (D-129).
  // A note is not private content, so no provider is ruled out.
  const dictation = new Dictation(
    () => providers.candidates().map((candidate) => ({ engine: candidate.engine, model: candidate.table.standard.model })),
    onInternalError,
  );

  const inbox = new InboxStore(db, clock, changed('inbox'));
  // "Approve by voice" (D-137). Off until the app's main process says the
  // user switched it on, and never stored here: a core that starts again
  // starts with it off.
  let voiceApproval = false;
  const gateway = new ToolGateway({
    tools: [
      ...createTodoTools(todos, notes),
      ...createNoteTools(notes, (id) => emit('notes.show', { id })),
      ...createReminderTools(reminders),
      ...createBirthdayTools(birthdays),
      ...createFileTools({ files, folders, picker, home, onFoldersChanged: changed('folders') }),
      ...createMemoryTools(memory),
      ...createCalendarTools({ account: google, calendar, onChanged: calendarChanged }),
    ],
    acl,
    audit,
    approvals,
    rules,
    judge,
    voiceApproval: () => voiceApproval,
    inbox,
    onRulesChanged: changed('rules'),
    onInternalError,
  });

  const chat = new ChatService({
    db,
    clock,
    providers,
    gateway,
    router,
    acl,
    audit,
    memory,
    promptNotes,
    emit: (event) => emit('chat.event', event),
    onInternalError,
  });

  const status = (): SystemStatus => ({
    appVersion: options.appVersion,
    coreVersion: CORE_VERSION,
    startedAt,
    database: { encrypted: true, cipher: DATABASE_CIPHER, schemaVersion },
    runtime: { node: process.versions.node, platform: process.platform },
    agent: { engine: providers.builtIn(), paused: acl.paused() },
  });

  const notifier: Notifier = options.notifier ?? { show: async () => {} };
  const tasks = new TaskService({
    db,
    clock,
    providers,
    gateway,
    acl,
    audit,
    inbox,
    memory,
    promptNotes,
    notifier,
    onChanged: changed('tasks'),
    onInternalError,
    runTimeoutMs: options.taskRunTimeoutMs,
  });
  const scheduler = new Scheduler({ db, clock, reminders, birthdays, tasks, inbox, notifier, onInternalError });
  rearmScheduler = () => scheduler.rearm();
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

  /** The same for something that has to ask Google first. */
  const directAsync = async <T>(action: () => Promise<T>): Promise<T> => {
    try {
      return await action();
    } catch (error) {
      if (error instanceof ToolError || error instanceof GoogleAuthError) throw new RpcError('refused', error.message);
      throw error;
    }
  };

  /** Runs a change to the model providers, turning a refusal into an error the client can show. */
  const providing = async <T>(action: () => T | Promise<T>): Promise<T> => {
    try {
      return await action();
    } catch (error) {
      if (error instanceof ProviderRefused || error instanceof ProviderProblem) throw new RpcError('refused', error.message);
      throw error;
    }
  };
  const startOfToday = (): Date => {
    const now = clock.now();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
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
  const handleClientRequest = createDispatcher(api, {
    'system.status': () => status(),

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
    'todos.add': (input) => {
      const todo = direct(() => todos.add(input));
      audit.append({ kind: 'user.todo', actor: 'user', data: { id: todo.id, action: 'added', title: todo.title } });
      return todo;
    },
    'todos.update': ({ id, ...patch }) => {
      const todo = direct(() => todos.update(id, patch));
      audit.append({ kind: 'user.todo', actor: 'user', data: { id, action: 'changed', title: todo.title } });
      return todo;
    },
    'todos.remove': ({ id }) => {
      const todo = direct(() => todos.remove(id));
      audit.append({ kind: 'user.todo', actor: 'user', data: { id, action: 'removed', title: todo.title } });
      return todo;
    },
    // The log names the note and what was done, never its text (D-116, D-127).
    'notes.list': () => ({ notes: notes.list() }),
    'notes.get': ({ id }) => direct(() => notes.get(id)),
    'notes.add': (input) => {
      const note = direct(() => notes.add(input));
      audit.append({ kind: 'user.note', actor: 'user', data: { id: note.id, action: 'added', title: note.title } });
      return note;
    },
    'notes.update': ({ id, ifUpdatedAt, ...patch }) => {
      const note = direct(() => notes.update(id, patch, ifUpdatedAt));
      audit.append({ kind: 'user.note', actor: 'user', data: { id, action: 'changed', title: note.title } });
      return note;
    },
    // The model here has no tools and stores nothing: its answer is a draft for the screen (D-129).
    'notes.dictate': async ({ id, draft, heard }) => {
      const title = direct(() => notes.get(id).title);
      if (acl.paused()) throw new RpcError('refused', 'The assistant is paused.');
      if (!dictation.ready()) throw new RpcError('refused', 'No model is connected to take dictation.');
      const result = await dictation.take({ draft, heard });
      audit.append({
        kind: 'user.note',
        actor: 'user',
        data: { id, action: 'dictated', title, heard: heard.length, result: result.action },
      });
      return result;
    },
    'notes.remove': ({ id }) => {
      const { body: _body, ...note } = direct(() => notes.remove(id));
      audit.append({ kind: 'user.note', actor: 'user', data: { id, action: 'removed', title: note.title } });
      return note;
    },
    'reminders.list': () => ({ reminders: reminders.list('all') }),
    'reminders.add': (input) => {
      const reminder = direct(() => reminders.add(input));
      audit.append({ kind: 'user.reminder', actor: 'user', data: { action: 'added', message: reminder.message } });
      return reminder;
    },
    'reminders.update': ({ id, ...patch }) => {
      const reminder = direct(() => reminders.update(id, patch));
      audit.append({ kind: 'user.reminder', actor: 'user', data: { action: 'changed', message: reminder.message } });
      return reminder;
    },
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

    'today.get': async () => {
      const now = clock.now();
      const today = localDate(now);
      let events: CalendarEvent[] | null = null;
      let calendarProblem: string | null = null;
      if (google.connected()) {
        try {
          const stale =
            todayEvents === null ||
            todayEvents.date !== today ||
            now.getTime() - todayEvents.at > TODAY_EVENTS_MAX_AGE_MS;
          if (stale) {
            const from = startOfToday();
            const listing = await calendar.events({
              from: from.toISOString(),
              to: new Date(from.getTime() + MS_PER_DAY).toISOString(),
              limit: 50,
            });
            todayEvents = { at: now.getTime(), date: today, events: listing.events };
          }
          events = todayEvents!.events;
        } catch (error) {
          // The rest of the Today screen does not depend on Google being reachable.
          events = [];
          calendarProblem = error instanceof ToolError ? error.message : 'The calendar could not be read.';
          if (!(error instanceof ToolError)) onInternalError(error, "Reading today's events failed");
        }
      }
      return {
        date: today,
        todos: todos.list({ status: 'open', dueBefore: today }),
        reminders: reminders.today(),
        birthdays: birthdays.list(7),
        briefing: tasks.latestBriefing(),
        inboxCount: inbox.count(),
        events,
        calendarProblem,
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
    'tasks.restoreBriefing': () => {
      const task = tasks.restoreBriefing();
      audit.append({
        kind: 'task.saved',
        actor: 'user',
        data: { task: task.name, schedule: task.schedule, capabilities: task.capabilities, enabled: task.enabled },
      });
      return task;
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
    'birthdays.add': (input) => {
      const birthday = direct(() => birthdays.add(input));
      audit.append({ kind: 'user.birthday', actor: 'user', data: { action: 'added', name: birthday.name } });
      return birthday;
    },
    'birthdays.update': ({ id, ...patch }) => {
      const birthday = direct(() => birthdays.update(id, patch));
      audit.append({ kind: 'user.birthday', actor: 'user', data: { action: 'changed', name: birthday.name } });
      return birthday;
    },
    'birthdays.remove': ({ id }) => {
      const birthday = direct(() => birthdays.remove(id));
      audit.append({ kind: 'user.birthday', actor: 'user', data: { action: 'removed', name: birthday.name } });
      return birthday;
    },

    'google.status': () => google.status(),
    'google.connect': async ({ clientId, clientSecret, access }) => {
      await directAsync(() => google.connect({ clientId, clientSecret, access }));
      calendar.reset();
      todayEvents = null;
      // Which account this is, for display. Not finding out is not a failure.
      const account = await calendar.calendars(true).then(
        (list) => list.find((item) => item.primary)?.id ?? null,
        () => null,
      );
      await google.rememberAccount(account);
      audit.append({ kind: 'google.connected', actor: 'user', data: { access, account } });
      emit('data.changed', { kind: 'calendar' });
      return google.status();
    },
    'google.cancelConnect': () => {
      google.cancelConnect();
      return null;
    },
    'google.disconnect': async ({ forgetClient }) => {
      const wasConnected = google.connected();
      const withdrawn = await google.disconnect(forgetClient ?? false);
      calendar.reset();
      todayEvents = null;
      if (wasConnected) audit.append({ kind: 'google.disconnected', actor: 'user', data: { withdrawn } });
      emit('data.changed', { kind: 'calendar' });
      return google.status();
    },
    'google.importBirthdays': async () => {
      const from = startOfToday();
      const { events } = await directAsync(() =>
        calendar.events({
          from: from.toISOString(),
          to: new Date(from.getTime() + 366 * MS_PER_DAY).toISOString(),
          limit: 250,
          birthdaysOnly: true,
        }),
      );
      const known = birthdays.list();
      let added = 0;
      let alreadyThere = 0;
      for (const event of events) {
        const name = birthdayName(event.title);
        const [, month, day] = event.start.split('-').map(Number);
        if (name === null || !event.allDay || month === undefined || day === undefined) continue;
        const match = (entry: { name: string; month: number; day: number }): boolean =>
          entry.month === month && entry.day === day && entry.name.toLowerCase() === name.toLowerCase();
        if (known.some(match)) {
          alreadyThere += 1;
          continue;
        }
        known.push(direct(() => birthdays.add({ name, month, day }, 'google')));
        added += 1;
      }
      audit.append({ kind: 'birthdays.imported', actor: 'user', data: { added, alreadyThere } });
      return { added, alreadyThere };
    },
    'calendar.agenda': async ({ days }) => {
      const from = startOfToday();
      return directAsync(() =>
        calendar.events({
          from: from.toISOString(),
          to: new Date(from.getTime() + (days ?? 14) * MS_PER_DAY).toISOString(),
          limit: 200,
        }),
      );
    },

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

    'providers.list': () => ({ providers: providers.list(), checkElsewhere: providers.checkElsewhere() }),
    'providers.update': async ({ id, enabled, privateContent }) => {
      const before = await providing(() => providers.info(id));
      const after = await providing(() => providers.update(id, { enabled, privateContent }));
      audit.append({
        kind: 'provider.changed',
        actor: 'user',
        data: {
          provider: after.label,
          ...(enabled === undefined || before.enabled === enabled ? {} : { enabled }),
          ...(privateContent === undefined || before.privateContent === privateContent ? {} : { privateContent }),
        },
      });
      return after;
    },
    'providers.move': async ({ id, direction }) => {
      const list = await providing(() => providers.move(id, direction));
      audit.append({ kind: 'provider.order', actor: 'user', data: { order: list.map((provider) => provider.label) } });
      return { providers: list };
    },
    // The log records that a key was saved or removed, never the key.
    'providers.setKey': async ({ id, key }) => {
      const info = await providing(() => providers.setKey(id, key));
      audit.append({ kind: 'provider.key', actor: 'user', data: { provider: info.label, action: 'saved' } });
      emit('data.changed', { kind: 'routing' });
      return info;
    },
    'providers.clearKey': async ({ id }) => {
      const info = await providing(() => providers.clearKey(id));
      audit.append({ kind: 'provider.key', actor: 'user', data: { provider: info.label, action: 'removed' } });
      return info;
    },
    'providers.models': async ({ id }) => ({ models: await providing(() => providers.models(id)) }),
    'providers.setCheckElsewhere': ({ enabled }) => {
      audit.append({ kind: 'provider.check', actor: 'user', data: { elsewhere: enabled } });
      return { checkElsewhere: providers.setCheckElsewhere(enabled) };
    },

    'routing.get': async ({ provider }) => ({ provider, table: await providing(() => providers.entries(provider)) }),
    'routing.set': async ({ provider, tier, model, effort }) => {
      const table = await providing(() => providers.setRoute(provider, tier, model, effort));
      audit.append({
        kind: 'routing.changed',
        actor: 'user',
        data: { provider: providers.label(provider), tier, model, effort },
      });
      emit('data.changed', { kind: 'routing' });
      return { table };
    },
    'routing.reset': async ({ provider }) => {
      const table = await providing(() => providers.resetRoutes(provider));
      audit.append({ kind: 'routing.reset', actor: 'user', data: { provider: providers.label(provider) } });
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

  // Requests only the app's main process makes (D-109). The main process
  // never passes them on from the window, so the page cannot make them; the
  // broker decides which requests a spoken answer may resolve.
  const handleVoiceRequest = createDispatcher(voiceApi, {
    'approvals.resolveSpoken': ({ id, decision }) => ({ resolved: approvals.resolveSpoken(id, decision) }),
    'voice.approval': ({ on }) => {
      if (on !== voiceApproval) {
        voiceApproval = on;
        audit.append({ kind: 'voice.approval', actor: 'user', data: { on } });
      }
      return { on: voiceApproval };
    },
  });
  const handleRequest: RpcHandler = (method, params) =>
    isMethodOf(voiceApi, method) ? handleVoiceRequest(method, params) : handleClientRequest(method, params);

  const interval = options.schedulerIntervalMs === undefined ? 30_000 : options.schedulerIntervalMs;
  if (interval !== null) scheduler.start(interval);

  return {
    handleRequest,
    status,
    tick,
    close: () => {
      google.cancelConnect();
      void audit.flushHead().catch(() => {});
      scheduler.stop();
      chat.cancelAll();
      tasks.shutdown();
      sqlite.close();
    },
  };
}

/**
 * The person's name from the title Google gives a birthday ("Ada Lovelace's
 * birthday"). Returns null when nothing usable is left.
 */
function birthdayName(title: string): string | null {
  const name = title
    .replace(/[\u0000-\u001f<>]/g, ' ')
    .replace(/['’]s birthday$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  return name === '' || /^(happy )?birthday!?$/i.test(name) ? null : name;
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
