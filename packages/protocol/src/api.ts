import { z } from 'zod';
import type { Contract } from './contract';
import {
  ActivityEntry,
  ApprovalOutcome,
  ApprovalRequest,
  ApprovalRule,
  BackgroundSettings,
  Birthday,
  Capability,
  CapabilityId,
  CapabilityState,
  ChatEvent,
  ChatMessage,
  ConversationSummary,
  Effort,
  FolderAccess,
  FolderMode,
  MemoryCategory,
  MemoryItem,
  PendingAction,
  Reminder,
  RoutingTable,
  ScheduledTask,
  TaskRun,
  TaskSchedule,
  Tier,
  Todo,
  TodaySummary,
} from './schemas';

/**
 * The public API of the core: everything a client (the desktop app today, a
 * remote client later) is allowed to ask for. Clients can call nothing else.
 *
 * Note what is absent: the agent has no way to reach any of these. Changing
 * permissions, answering an approval and pausing are client-only actions.
 */

const NoParams = z.object({}).strict();
const Id = z.string().min(1).max(64);

export const SystemStatus = z.object({
  appVersion: z.string(),
  coreVersion: z.string(),
  startedAt: z.string(),
  database: z.object({
    encrypted: z.boolean(),
    cipher: z.string(),
    schemaVersion: z.number().int().nonnegative(),
  }),
  runtime: z.object({
    node: z.string(),
    platform: z.string(),
  }),
  agent: z.object({
    engine: z.string(),
    defaultModel: z.string(),
    defaultEffort: Effort,
    paused: z.boolean(),
  }),
});
export type SystemStatus = z.infer<typeof SystemStatus>;

export const api = {
  'system.status': { params: NoParams, result: SystemStatus },

  'chat.send': {
    params: z
      .object({
        conversationId: Id.optional(),
        text: z.string().trim().min(1).max(8000),
        /** Pick the tier yourself instead of letting the router decide. */
        tier: Tier.optional(),
        /** Override the model or effort outright, whatever the tier. */
        model: z.string().min(1).max(100).optional(),
        effort: Effort.optional(),
      })
      .strict(),
    result: z.object({ conversationId: z.string(), turnId: z.string() }),
  },
  'chat.cancel': { params: z.object({ turnId: Id }).strict(), result: z.null() },
  'chat.history': {
    params: z.object({ conversationId: Id }).strict(),
    result: z.object({ messages: z.array(ChatMessage) }),
  },
  'chat.conversations': {
    params: NoParams,
    result: z.object({ conversations: z.array(ConversationSummary) }),
  },

  'approvals.pending': {
    params: NoParams,
    result: z.object({ approvals: z.array(ApprovalRequest) }),
  },
  'approvals.resolve': {
    // "always" approves this request and saves a standing approval for the
    // same kind of action; it is refused when the request does not offer it.
    params: z.object({ id: Id, decision: z.enum(['approve', 'always', 'deny']) }).strict(),
    result: z.object({ resolved: z.boolean() }),
  },
  'rules.list': { params: NoParams, result: z.object({ rules: z.array(ApprovalRule) }) },
  'rules.revoke': { params: z.object({ id: Id }).strict(), result: z.null() },

  // Folder paths are never accepted from a client. Each of these opens the
  // host's own folder picker, so the path always comes from the user's hand.
  'folders.list': {
    params: NoParams,
    result: z.object({ workspace: FolderAccess.nullable(), grants: z.array(FolderAccess) }),
  },
  'folders.chooseWorkspace': {
    params: NoParams,
    result: z.object({ workspace: FolderAccess.nullable() }),
  },
  'folders.grant': {
    params: z
      .object({ mode: FolderMode, expiresInDays: z.number().int().min(1).max(365).nullable() })
      .strict(),
    result: z.object({ grant: FolderAccess.nullable() }),
  },
  'folders.revoke': { params: z.object({ id: Id }).strict(), result: z.null() },

  'todos.list': {
    params: z.object({ status: z.enum(['open', 'done', 'all']).optional() }).strict(),
    result: z.object({ todos: z.array(Todo) }),
  },
  'todos.setDone': {
    params: z.object({ id: Id, done: z.boolean() }).strict(),
    result: Todo,
  },
  'reminders.list': { params: NoParams, result: z.object({ reminders: z.array(Reminder) }) },
  // Direct user actions on a reminder, from a notification button or the Today screen.
  'reminders.snooze': {
    params: z.object({ id: Id, minutes: z.number().int().min(1).max(7 * 24 * 60) }).strict(),
    result: Reminder,
  },
  'reminders.cancel': { params: z.object({ id: Id }).strict(), result: Reminder },

  'today.get': { params: NoParams, result: TodaySummary },

  // What the assistant remembers. You can read, correct and erase all of it here.
  'memory.list': {
    params: NoParams,
    /** `removed` holds items the assistant took out; you can restore or erase them. */
    result: z.object({ items: z.array(MemoryItem), removed: z.array(MemoryItem) }),
  },
  'memory.add': {
    params: z.object({ content: z.string().trim().min(1).max(500), category: MemoryCategory.optional() }).strict(),
    result: MemoryItem,
  },
  'memory.update': {
    params: z.object({ id: Id, content: z.string().trim().min(1).max(500) }).strict(),
    result: MemoryItem,
  },
  /** Erases one item for good. */
  'memory.delete': { params: z.object({ id: Id }).strict(), result: z.null() },
  'memory.restore': { params: z.object({ id: Id }).strict(), result: MemoryItem },
  /** Erases everything the assistant remembers, for good. */
  'memory.clear': { params: NoParams, result: z.object({ erased: z.number().int() }) },

  // Scheduled tasks are created and changed only here. The agent has no tool
  // for it, so nothing it reads can make it schedule work for itself.
  'tasks.list': { params: NoParams, result: z.object({ tasks: z.array(ScheduledTask) }) },
  'tasks.save': {
    params: z
      .object({
        id: Id.optional(),
        name: z.string().trim().min(1).max(80),
        prompt: z.string().trim().min(1).max(2000),
        schedule: TaskSchedule,
        capabilities: z.array(CapabilityId).max(20),
        tier: Tier,
        enabled: z.boolean(),
      })
      .strict(),
    result: ScheduledTask,
  },
  'tasks.delete': { params: z.object({ id: Id }).strict(), result: z.null() },
  'tasks.runNow': { params: z.object({ id: Id }).strict(), result: z.object({ runId: z.string() }) },
  'tasks.runs': {
    params: z.object({ taskId: Id.optional(), limit: z.number().int().min(1).max(100).optional() }).strict(),
    result: z.object({ runs: z.array(TaskRun) }),
  },

  // The approval inbox for unattended runs.
  'inbox.list': { params: NoParams, result: z.object({ actions: z.array(PendingAction) }) },
  'inbox.resolve': {
    params: z.object({ id: Id, decision: z.enum(['approve', 'deny']) }).strict(),
    result: z.object({
      outcome: z.enum(['executed', 'denied', 'failed', 'gone']),
      detail: z.string().nullable(),
    }),
  },

  'background.get': { params: NoParams, result: BackgroundSettings },
  'background.set': { params: BackgroundSettings.strict(), result: BackgroundSettings },
  /** The host calls this when the computer wakes, so anything missed is caught up at once. */
  'system.wake': { params: NoParams, result: z.null() },
  'birthdays.list': { params: NoParams, result: z.object({ birthdays: z.array(Birthday) }) },

  'permissions.list': {
    params: NoParams,
    result: z.object({ capabilities: z.array(Capability), paused: z.boolean() }),
  },
  'permissions.set': {
    params: z.object({ id: CapabilityId, state: CapabilityState }).strict(),
    result: Capability,
  },
  'agent.setPaused': {
    params: z.object({ paused: z.boolean() }).strict(),
    result: z.object({ paused: z.boolean() }),
  },

  'routing.get': { params: NoParams, result: z.object({ table: RoutingTable, engine: z.string() }) },
  'routing.set': {
    params: z.object({ tier: Tier, model: z.string().trim().min(1).max(100), effort: Effort }).strict(),
    result: z.object({ table: RoutingTable }),
  },
  'routing.reset': { params: NoParams, result: z.object({ table: RoutingTable }) },
  'usage.summary': {
    params: z.object({ days: z.number().int().min(1).max(365).optional() }).strict(),
    result: z.object({
      days: z.number().int(),
      rows: z.array(
        z.object({ tier: Tier.nullable(), model: z.string(), effort: Effort.nullable(), replies: z.number().int() }),
      ),
    }),
  },

  'activity.list': {
    params: z
      .object({
        limit: z.number().int().min(1).max(200).optional(),
        beforeSeq: z.number().int().positive().optional(),
      })
      .strict(),
    result: z.object({ entries: z.array(ActivityEntry) }),
  },
  'activity.verify': {
    params: NoParams,
    result: z.object({
      ok: z.boolean(),
      checked: z.number().int(),
      brokenAtSeq: z.number().int().nullable(),
    }),
  },
} satisfies Contract;

export type Api = typeof api;

/** Events the core pushes to clients. */
export const events = {
  'core.ready': SystemStatus,
  'core.failed': z.object({ message: z.string() }),
  'chat.event': ChatEvent,
  'approval.requested': ApprovalRequest,
  'approval.resolved': z.object({ id: z.string(), outcome: ApprovalOutcome }),
  'data.changed': z.object({
    kind: z.enum([
      'todos',
      'reminders',
      'birthdays',
      'permissions',
      'activity',
      'folders',
      'rules',
      'routing',
      'tasks',
      'inbox',
      'memory',
    ]),
  }),
  'agent.paused': z.object({ paused: z.boolean() }),
  /** Sent by the host, not the core: show this screen (after a notification click). */
  'host.navigate': z.object({ section: z.enum(['today', 'automations']) }),
} as const;

export type EventTopic = keyof typeof events;
export type EventPayload<T extends EventTopic> = z.infer<(typeof events)[T]>;
