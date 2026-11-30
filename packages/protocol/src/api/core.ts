import { z } from 'zod';
import type { Contract } from '../contract';
import {
  ActivityEntry,
  ApprovalRequest,
  ApprovalRule,
  BackgroundSettings,
  Birthday,
  BirthdayDay,
  BirthdayMonth,
  BirthdayName,
  BirthdayNotes,
  BirthdayYear,
  CalendarAccess,
  CalendarEvent,
  Capability,
  CapabilityId,
  CapabilityState,
  ChatMessage,
  ConversationSummary,
  DateOrDateTime,
  DateTime,
  Effort,
  FolderAccess,
  FolderMode,
  GoogleStatus,
  MemoryCategory,
  MemoryItem,
  Note,
  NoteBody,
  NoteSummary,
  NoteTitle,
  PendingAction,
  Priority,
  ProviderId,
  ProviderInfo,
  Reminder,
  ReminderMessage,
  RepeatRule,
  RoutingEntries,
  ScheduledTask,
  TaskRun,
  TaskSchedule,
  Tier,
  Todo,
  TodoNotes,
  TodoTags,
  TodoTitle,
  TodaySummary,
} from '../schemas';
import { Id, NoParams } from './shapes';

/**
 * The public API of the core: everything a client (the desktop app today, a
 * remote client later) is allowed to ask for. Clients can call nothing else.
 *
 * Note what is absent: the agent has no way to reach any of these. Changing
 * permissions, answering an approval and pausing are client-only actions.
 */


/** The longest text a message can hold, and so the most that can be heard at once. */
export const MESSAGE_LIMIT = 8000;
/** The longest one remembered item, a scheduled task's name and its instructions may be. */
export const MEMORY_ITEM_LIMIT = 500;
export const TASK_NAME_LIMIT = 80;
export const TASK_PROMPT_LIMIT = 2000;
export const WAKE_PHRASE_LIMIT = 60;

export const ClaudeAuthState = z.object({
  /** login: the Claude Code sign-in already on this computer. token: a dedicated token kept by this app. */
  mode: z.enum(['login', 'token']),
});
export type ClaudeAuthState = z.infer<typeof ClaudeAuthState>;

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
    /** The provider that needs no key: the Claude subscription, or the scripted engine in tests. */
    engine: z.string(),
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
        text: z.string().trim().min(1).max(MESSAGE_LIMIT),
        /** Pick the tier yourself instead of letting the router decide. */
        tier: Tier.optional(),
        /** Have this provider answer, instead of the first one that can. */
        provider: ProviderId.optional(),
        /** Override the model or effort outright, whatever the tier. */
        model: z.string().min(1).max(100).optional(),
        effort: Effort.optional(),
        /**
         * The message was spoken (D-109). It only ever makes the turn stricter:
         * a change that would run without asking asks to be confirmed instead.
         */
        spoken: z.boolean().optional(),
        /**
         * The message followed the wake phrase (D-132). If the conversation
         * named has read outside content, the message starts a new one instead,
         * so that what was read cannot steer it and a spoken yes can answer it.
         * It can only leave history behind, which leaving `conversationId` out
         * does too. The result says which conversation the message went to.
         */
        afterWake: z.boolean().optional(),
      })
      .strict(),
    result: z.object({ conversationId: z.string(), turnId: z.string() }),
  },
  'chat.cancel': { params: z.object({ turnId: Id }).strict(), result: z.null() },
  /**
   * The user said stop while the reply was read aloud (D-125): the turn may
   * finish its words, and every tool it asks for from now on is refused.
   */
  'chat.settle': { params: z.object({ turnId: Id }).strict(), result: z.null() },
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
  // Your own changes on the Todos, Reminders and Birthdays screens. They are
  // client requests, not tools: they go straight to the store and are logged
  // as yours. The limits are the ones the assistant's tools are held to.
  'todos.add': {
    params: z
      .object({
        title: TodoTitle,
        notes: TodoNotes.optional(),
        dueAt: DateOrDateTime.optional(),
        priority: Priority.optional(),
        tags: TodoTags.optional(),
        /** Links the todo to a note (D-127). Only the link is kept. */
        noteId: Id.optional(),
      })
      .strict(),
    result: Todo,
  },
  /** Null for notes, dueAt or noteId clears it. Ticking a todo off is `todos.setDone`. */
  'todos.update': {
    params: z
      .object({
        id: Id,
        title: TodoTitle.optional(),
        notes: TodoNotes.nullable().optional(),
        dueAt: DateOrDateTime.nullable().optional(),
        priority: Priority.optional(),
        tags: TodoTags.optional(),
        noteId: Id.nullable().optional(),
      })
      .strict(),
    result: Todo,
  },
  'todos.remove': { params: z.object({ id: Id }).strict(), result: Todo },

  // Your own notes, on the Notes screen (D-127). The list leaves the text out.
  'notes.list': { params: NoParams, result: z.object({ notes: z.array(NoteSummary) }) },
  'notes.get': { params: z.object({ id: Id }).strict(), result: Note },
  'notes.add': { params: z.object({ title: NoteTitle, body: NoteBody.optional() }).strict(), result: Note },
  /**
   * `ifUpdatedAt` is when the note last changed as the screen saw it. A save
   * over a note that has changed since is refused, so an open editor cannot
   * silently undo a line the assistant added meanwhile.
   */
  'notes.update': {
    params: z
      .object({ id: Id, title: NoteTitle.optional(), body: NoteBody.optional(), ifUpdatedAt: z.string().max(40).optional() })
      .strict(),
    result: Note,
  },
  'notes.remove': { params: z.object({ id: Id }).strict(), result: NoteSummary },
  /**
   * Dictation into an open note (D-129). `draft` is the text on screen and
   * `heard` one stretch of speech. A model with no tools says what the text
   * should now be: `text` is the whole new draft. Nothing is stored; the screen
   * shows the draft and saving is `notes.update`. `undo` asks the screen to go
   * back to its own earlier draft, and `none` means nothing changed.
   */
  'notes.dictate': {
    params: z.object({ id: Id, draft: NoteBody, heard: z.string().trim().min(1).max(MESSAGE_LIMIT) }).strict(),
    result: z.discriminatedUnion('action', [
      z.object({ action: z.enum(['append', 'rewrite']), text: NoteBody }).strict(),
      z.object({ action: z.enum(['undo', 'none']) }).strict(),
    ]),
  },
  'reminders.list': { params: NoParams, result: z.object({ reminders: z.array(Reminder) }) },
  'reminders.add': {
    params: z.object({ message: ReminderMessage, fireAt: DateTime, recurrence: RepeatRule.optional() }).strict(),
    result: Reminder,
  },
  /** Only a reminder that is still scheduled can be changed. Null for recurrence stops it repeating. */
  'reminders.update': {
    params: z
      .object({
        id: Id,
        message: ReminderMessage.optional(),
        fireAt: DateTime.optional(),
        recurrence: RepeatRule.nullable().optional(),
      })
      .strict(),
    result: Reminder,
  },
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
    params: z.object({ content: z.string().trim().min(1).max(MEMORY_ITEM_LIMIT), category: MemoryCategory.optional() }).strict(),
    result: MemoryItem,
  },
  'memory.update': {
    params: z.object({ id: Id, content: z.string().trim().min(1).max(MEMORY_ITEM_LIMIT) }).strict(),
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
        name: z.string().trim().min(1).max(TASK_NAME_LIMIT),
        prompt: z.string().trim().min(1).max(TASK_PROMPT_LIMIT),
        schedule: TaskSchedule,
        capabilities: z.array(CapabilityId).max(20),
        tier: Tier,
        enabled: z.boolean(),
      })
      .strict(),
    result: ScheduledTask,
  },
  'tasks.delete': { params: z.object({ id: Id }).strict(), result: z.null() },
  /** Brings the built-in daily briefing back after it was deleted. */
  'tasks.restoreBriefing': { params: NoParams, result: ScheduledTask },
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
  'birthdays.add': {
    params: z
      .object({
        name: BirthdayName,
        month: BirthdayMonth,
        day: BirthdayDay,
        year: BirthdayYear.optional(),
        notes: BirthdayNotes.optional(),
      })
      .strict(),
    result: Birthday,
  },
  /** Null for year or notes clears it. */
  'birthdays.update': {
    params: z
      .object({
        id: Id,
        name: BirthdayName.optional(),
        month: BirthdayMonth.optional(),
        day: BirthdayDay.optional(),
        year: BirthdayYear.nullable().optional(),
        notes: BirthdayNotes.nullable().optional(),
      })
      .strict(),
    result: Birthday,
  },
  'birthdays.remove': { params: z.object({ id: Id }).strict(), result: Birthday },

  // The Google connection is made and removed only here. The agent has no
  // tool for it and never sees the client secret or the sign-in token.
  'google.status': { params: NoParams, result: GoogleStatus },
  /**
   * Opens Google's sign-in page in the browser and waits for the user to
   * finish there. A client id and secret are needed the first time only.
   */
  'google.connect': {
    params: z
      .object({
        clientId: z
          .string()
          .trim()
          .max(200)
          .regex(/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/, 'That does not look like a Google client ID.')
          .optional(),
        clientSecret: z.string().trim().min(8).max(200).regex(/^\S+$/).optional(),
        access: CalendarAccess,
      })
      .strict(),
    result: GoogleStatus,
  },
  'google.cancelConnect': { params: NoParams, result: z.null() },
  /** Withdraws the assistant's access at Google and erases the stored sign-in. */
  'google.disconnect': {
    params: z.object({ forgetClient: z.boolean().optional() }).strict(),
    result: GoogleStatus,
  },
  /** Copies birthdays from Google Calendar into the local list. Reads only. */
  'google.importBirthdays': {
    params: NoParams,
    result: z.object({ added: z.number().int(), alreadyThere: z.number().int() }),
  },
  /** Upcoming events, for the Calendar screen. */
  'calendar.agenda': {
    params: z.object({ days: z.number().int().min(1).max(60).optional() }).strict(),
    result: z.object({ events: z.array(CalendarEvent), truncated: z.boolean() }),
  },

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

  // Model providers are connected, switched and ordered only here. A key is
  // write-only: it can be saved or removed but never read back, and the agent
  // has no tool that reaches any of this.
  'providers.list': {
    params: NoParams,
    result: z.object({
      /** In the order they are tried. */
      providers: z.array(ProviderInfo),
      /** Whether the independent check on risky actions goes to a different provider when one is available. */
      checkElsewhere: z.boolean(),
    }),
  },
  'providers.update': {
    params: z.object({ id: ProviderId, enabled: z.boolean().optional(), privateContent: z.boolean().optional() }).strict(),
    result: ProviderInfo,
  },
  /** Moves a provider one place earlier or later in the order they are tried. */
  'providers.move': {
    params: z.object({ id: ProviderId, direction: z.enum(['up', 'down']) }).strict(),
    result: z.object({ providers: z.array(ProviderInfo) }),
  },
  /** Checks the key with the provider, stores it, and suggests a model for each level. */
  'providers.setKey': {
    params: z.object({ id: ProviderId, key: z.string().trim().min(8).max(400).regex(/^\S+$/) }).strict(),
    result: ProviderInfo,
  },
  'providers.clearKey': { params: z.object({ id: ProviderId }).strict(), result: ProviderInfo },
  /** The models the provider says this key can use, for choosing one by hand. */
  'providers.models': {
    params: z.object({ id: ProviderId }).strict(),
    result: z.object({ models: z.array(z.string()) }),
  },
  'providers.setCheckElsewhere': {
    params: z.object({ enabled: z.boolean() }).strict(),
    result: z.object({ checkElsewhere: z.boolean() }),
  },

  'routing.get': {
    params: z.object({ provider: ProviderId }).strict(),
    result: z.object({ provider: ProviderId, table: RoutingEntries }),
  },
  'routing.set': {
    params: z
      .object({ provider: ProviderId, tier: Tier, model: z.string().trim().min(1).max(100), effort: Effort })
      .strict(),
    result: z.object({ table: RoutingEntries }),
  },
  /** Back to the provider's own defaults, or to a fresh suggestion from its model list. */
  'routing.reset': {
    params: z.object({ provider: ProviderId }).strict(),
    result: z.object({ table: RoutingEntries }),
  },
  'usage.summary': {
    params: z.object({ days: z.number().int().min(1).max(365).optional() }).strict(),
    result: z.object({
      days: z.number().int(),
      rows: z.array(
        z.object({
          engine: z.string().nullable(),
          tier: Tier.nullable(),
          model: z.string(),
          effort: Effort.nullable(),
          replies: z.number().int(),
        }),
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
      /** The first entry that was edited or has a neighbour missing. */
      brokenAtSeq: z.number().int().nullable(),
      /** Set when the newest entries are gone: the log now ends here but is known to have gone further. */
      missingAfterSeq: z.number().int().nullable(),
    }),
  },

  // How the assistant signs in to Claude. A token is write-only: it can be
  // set or cleared from here but never read back.
  'claude.auth.get': { params: NoParams, result: ClaudeAuthState },
  'claude.auth.setToken': {
    params: z.object({ token: z.string().trim().min(20).max(4096).regex(/^\S+$/) }).strict(),
    result: ClaudeAuthState,
  },
  'claude.auth.clearToken': { params: NoParams, result: ClaudeAuthState },
} satisfies Contract;

export type Api = typeof api;
