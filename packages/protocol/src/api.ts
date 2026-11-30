import { z } from 'zod';
import type { Contract } from './contract';
import {
  ActivityEntry,
  ApprovalOutcome,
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
  ChatEvent,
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

/** The languages offered for listening, by their two-letter codes. */
export const LISTEN_LANGUAGES = {
  en: 'English',
  fr: 'French',
  de: 'German',
  es: 'Spanish',
  it: 'Italian',
  pt: 'Portuguese',
  nl: 'Dutch',
  hi: 'Hindi',
  ta: 'Tamil',
  ja: 'Japanese',
  ko: 'Korean',
  zh: 'Chinese',
} as const;
export const ListenLanguage = z.enum(Object.keys(LISTEN_LANGUAGES) as [keyof typeof LISTEN_LANGUAGES]);
export type ListenLanguage = z.infer<typeof ListenLanguage>;

/**
 * The voices that came with the app's voice model (D-108), by their file
 * names. The first letter says the accent: a for American, b for British.
 */
export const MODEL_VOICES = {
  af_heart: 'Heart, American',
  af_bella: 'Bella, American',
  am_michael: 'Michael, American',
  am_fenrir: 'Fenrir, American',
  bf_emma: 'Emma, British',
  bm_george: 'George, British',
} as const;
export const ModelVoice = z.enum(Object.keys(MODEL_VOICES) as [keyof typeof MODEL_VOICES]);
export type ModelVoice = z.infer<typeof ModelVoice>;

/** The most sentences one request may hand the speaking window, and the longest one. */
export const SPEAK_SENTENCES_LIMIT = 50;
export const SPEAK_SENTENCE_LIMIT = 2000;

/** How many sentences one stretch of reading aloud can be counted to. */
export const SPEAK_DONE_LIMIT = 100_000;

/**
 * Whether the speaking window is speaking, whether its model failed, and how
 * many of the sentences it was given since it began it has read to the end
 * (D-125), so a stopped reply can be read on. Never text.
 */
export const SpeakState = z.object({
  speaking: z.boolean(),
  problem: z.enum(['model']).nullable(),
  done: z.number().int().min(0).max(SPEAK_DONE_LIMIT),
});
export type SpeakState = z.infer<typeof SpeakState>;

/**
 * What the speaking window's page may tell the host: whether it has finished,
 * and with which "say" (`seq`, the host's own count), so that a late report
 * about earlier sentences is not taken for one about the latest.
 */
export const SpeakPageState = z
  .object({ seq: z.number().int().min(0), ...SpeakState.shape })
  .strict();

/** How many notices the reminder card shows at once; later ones wait their turn (D-121). */
export const CARD_LIMIT = 4;
/** How much of a due reminder is read aloud after the chime (D-122). */
export const ALERT_SENTENCES_LIMIT = 6;
export const ALERT_SENTENCE_LIMIT = 300;

/**
 * What the reminder card's page is given to show. The key is the host's own
 * count, never a reminder's id, and the text is shown as text.
 */
export const CardView = z
  .object({
    cards: z
      .array(
        z
          .object({
            key: z.string().min(1).max(32),
            title: z.string().max(120),
            body: z.string().max(600),
            /** A reminder can be snoozed; a birthday can only be closed. */
            snooze: z.boolean(),
          })
          .strict(),
      )
      .max(CARD_LIMIT),
    /** How many more are waiting behind the ones shown. */
    more: z.number().int().min(0),
  })
  .strict();
export type CardView = z.infer<typeof CardView>;

/** The sound the card's page is asked to make: a chime, words in one of the Mac's voices, or one then the other. */
export const CardSound = z
  .object({
    seq: z.number().int().min(0),
    chime: z.boolean(),
    say: z.array(z.string().min(1).max(ALERT_SENTENCE_LIMIT)).max(ALERT_SENTENCES_LIMIT),
    voice: z.string().min(1).max(200).nullable(),
    rate: z.number().min(0.5).max(2),
  })
  .strict();
export type CardSound = z.infer<typeof CardSound>;

/** All the card's page may tell the host: which button was pressed on which card, or that a sound has ended. */
export const CardReport = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('done'), key: z.string().min(1).max(32) }).strict(),
  z.object({ kind: z.literal('snooze'), key: z.string().min(1).max(32) }).strict(),
  z.object({ kind: z.literal('sounded'), seq: z.number().int().min(0) }).strict(),
]);
export type CardReport = z.infer<typeof CardReport>;

/**
 * What the voice session is doing (D-113). `approvalId` names the request
 * being confirmed aloud, or the one that needs a click; `again` is the second
 * time of asking.
 */
export const VoiceState = z
  .object({
    state: z.enum(['off', 'waiting', 'request', 'replying', 'follow-up', 'confirming', 'needs-click', 'dictating']),
    approvalId: z.string().min(1).max(64).nullable(),
    again: z.boolean(),
  })
  .strict();
export type VoiceState = z.infer<typeof VoiceState>;

/**
 * The name that wakes the assistant: two to four words of letters, such as
 * "Hey Assistant" (D-111). Kept plain, so that it can be compared with what
 * the wake model hears.
 */
export const WakePhrase = z
  .string()
  .trim()
  .max(WAKE_PHRASE_LIMIT)
  .regex(/^\p{L}[\p{L}']*(?: \p{L}[\p{L}']*){1,3}$/u);

/**
 * A name or word the speech model is told to expect (D-115): letters, with
 * spaces, hyphens and apostrophes inside it, and nothing else. It is shown to
 * the model as text, so it is kept to what a name can be.
 */
export const ListenWord = z
  .string()
  .trim()
  .min(2)
  .max(40)
  .regex(/^\p{L}[\p{L}\p{M}' -]*$/u);
export const LISTEN_WORDS_LIMIT = 50;
export const ListenWords = z.array(ListenWord).max(LISTEN_WORDS_LIMIT);

/** What the listening window can be doing, and what stopped it, if anything did. */
export const ListenState = z.object({
  /** `hearing`: listening, and someone is speaking now. */
  state: z.enum(['loading', 'listening', 'hearing', 'off']),
  problem: z.enum(['microphone', 'model']).nullable(),
});
export type ListenState = z.infer<typeof ListenState>;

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
      'notes',
      'permissions',
      'activity',
      'folders',
      'rules',
      'routing',
      'tasks',
      'inbox',
      'memory',
      'google',
      'calendar',
      'providers',
    ]),
  }),
  'agent.paused': z.object({ paused: z.boolean() }),
  /**
   * The assistant was asked to open a note (D-131): the app shows it. This is
   * the only event by which the assistant moves the screen, it names one of the
   * user's own notes by id, and it carries none of the note's text.
   */
  'notes.show': z.object({ id: Id }).strict(),
  /** Sent by the host, not the core: show this screen (after a notification click). */
  'host.navigate': z.object({ section: z.enum(['today', 'automations', 'chat']) }),
  /**
   * Sent by the host: words heard by the listening window. Text only, never
   * sound. `send` is true when the voice session heard a request (D-113): the
   * chat sends it at once, marked spoken. Otherwise it goes into the box.
   */
  'host.listen.heard': z
    .object({
      text: z.string().min(1).max(MESSAGE_LIMIT),
      send: z.boolean(),
      /** With `send`: the request followed the wake phrase, and was not a follow-up to a reply (D-132). */
      afterWake: z.boolean(),
    })
    .strict(),
  /**
   * Sent by the host: what the voice session is doing (D-113). While
   * `confirming`, the chat reads the waiting request's own title, which it has
   * from `approval.requested`; while `needs-click`, one fixed sentence.
   */
  'host.voice.state': VoiceState,
  /**
   * Sent by the host: a stop word was heard while a reply was under way
   * (D-124). The chat stops reading, keeps what is left to read, and tells the
   * turn to finish in words (D-125). It carries nothing of what was heard.
   */
  'host.voice.interrupted': z.object({}).strict(),
  /**
   * Sent by the host: a resume word was heard after a reply was stopped by
   * voice (D-125). The chat reads the rest of that reply. It carries nothing.
   */
  'host.voice.resumed': z.object({}).strict(),
  /**
   * Sent by the host: dictation into the open note has begun (D-130), by the
   * Dictate button or, in always listening, by a fixed word. The Notes screen
   * answers with `host.dictate.stop` when no note is open.
   */
  'host.dictate.started': z.object({}).strict(),
  /**
   * Sent by the host: one stretch of speech heard while dictating. Text only.
   * It is for the open note's draft and is never a request to the assistant.
   */
  'host.dictate.heard': z.object({ text: z.string().min(1).max(MESSAGE_LIMIT) }).strict(),
  /**
   * Sent by the host: dictation is over. `save` and `discard` follow a fixed
   * word heard by the voice session; `stopped` is everything else (the button,
   * a minute of quiet, a pause), and leaves the draft on screen, unsaved.
   */
  'host.dictate.ended': z.object({ outcome: z.enum(['save', 'discard', 'stopped']) }).strict(),
  /** Sent by the host: listening started, stopped or could not go on. */
  'host.listen.state': ListenState,
  /** Sent by the host: the natural voice started or finished speaking, or its model failed. */
  'host.speak.state': SpeakState.strict(),
} as const;

export type EventTopic = keyof typeof events;
export type EventPayload<T extends EventTopic> = z.infer<(typeof events)[T]>;

/**
 * Things only the host application can do, such as starting at login. Served
 * by the host itself rather than the core, and equally closed to the agent.
 */
/** Which look the window wears: the light one, the dark one, or whichever the system is in. */
export const Appearance = z.enum(['system', 'light', 'dark']);
export type Appearance = z.infer<typeof Appearance>;

/**
 * How replies are read aloud and how the app listens. Only the window and the
 * host act on these; the agent can neither read nor change them.
 */
export const SpeechSettings = z.object({
  speakReplies: z.boolean(),
  /** Who reads replies: the Mac's own voices (at first) or the voice model that came with the app (D-107). */
  speaker: z.enum(['mac', 'model']),
  /** The voice model's voice, used while `speaker` is `model`. */
  modelVoice: ModelVoice,
  /** A system voice by its identifier, or null for the system's default voice. */
  voice: z.string().min(1).max(200).nullable(),
  /** 1 is the voice's ordinary pace. */
  speechRate: z.number().min(0.5).max(2),
  /** Whether a due reminder is read aloud after its chime (D-122). On at first. */
  readReminders: z.boolean(),
  /** Whether the app may listen through the microphone and turn speech into text on this Mac. Off at first. */
  listenInApp: z.boolean(),
  /** The language spoken to the assistant. */
  listenLanguage: ListenLanguage,
  /**
   * Listen for the wake phrase whenever the app runs, window open or not
   * (D-112). Off at first, and switched on only after a native dialog.
   */
  alwaysListen: z.boolean(),
  wakePhrase: WakePhrase,
  /** Names and words you say that the speech model should expect (D-115). None at first. */
  listenWords: ListenWords,
  /**
   * Whether a reply read by the natural voice can be stopped by saying a stop
   * word (D-124). On at first; it matters only while the app is listening.
   */
  interruptByVoice: z.boolean(),
  /**
   * Whether a request that would need a click may be read out in full and
   * answered with a spoken yes (D-137). Off at first, switched on only after a
   * native dialog, and never on without always listening.
   */
  approveByVoice: z.boolean(),
});
export type SpeechSettings = z.infer<typeof SpeechSettings>;

export const HostSettings = z.object({
  /** False when running from source, where some settings do not apply. */
  packaged: z.boolean(),
  startAtLogin: z.boolean(),
  appearance: Appearance,
  ...SpeechSettings.shape,
});
export type HostSettings = z.infer<typeof HostSettings>;

export const hostApi = {
  'host.settings.get': { params: NoParams, result: HostSettings },
  'host.settings.setStartAtLogin': {
    params: z.object({ enabled: z.boolean() }).strict(),
    result: HostSettings,
  },
  'host.settings.setAppearance': {
    params: z.object({ appearance: Appearance }).strict(),
    result: HostSettings,
  },
  /** Changes any of the speech settings; the ones left out stay as they are. */
  'host.settings.setSpeech': {
    params: SpeechSettings.partial().strict(),
    result: HostSettings,
  },
  /**
   * Starts listening in the app's own listening window, which turns what you
   * say into text on this Mac (D-102). Refused unless Listen in the app is on
   * and the window is in front. What is heard arrives as `host.listen.heard`.
   */
  'host.listen.start': {
    /**
     * Nothing may be asked for with it: listening for stop words while a reply
     * is read belongs to the voice session in the main process (D-126).
     */
    params: z.object({}).strict(),
    result: ListenState,
  },
  'host.listen.stop': { params: NoParams, result: ListenState },
  /**
   * Starts dictation into the note that is open (D-130). With always listening
   * on, the voice session takes it; otherwise the microphone button's way of
   * listening is used, with the same limits. What is heard arrives as
   * `host.dictate.heard`. Nothing can be asked for with it.
   */
  'host.dictate.start': { params: z.object({}).strict(), result: z.null() },
  'host.dictate.stop': { params: NoParams, result: z.null() },
  /**
   * Reads sentences aloud with the voice model, in the app's hidden speaking
   * window (D-107). Refused unless the natural voice is chosen. The voice is
   * always the one saved in Settings, never the page's choice. Whether it is
   * speaking arrives as `host.speak.state`.
   */
  'host.speak.say': {
    params: z
      .object({
        sentences: z.array(z.string().min(1).max(SPEAK_SENTENCE_LIMIT)).min(1).max(SPEAK_SENTENCES_LIMIT),
        rate: SpeechSettings.shape.speechRate,
      })
      .strict(),
    result: SpeakState,
  },
  /** Stops the voice model at once and drops whatever was waiting. */
  'host.speak.stop': { params: NoParams, result: SpeakState },
  /**
   * The chat says when it starts and stops reading aloud, with either voice,
   * so the voice session keeps the microphone off meanwhile (D-113). Getting
   * this wrong can only open the microphone early or late; it approves nothing.
   */
  'host.voice.speaking': { params: z.object({ speaking: z.boolean() }).strict(), result: z.null() },
  /**
   * The chat says that it has read a request out to its last word (D-137).
   * A request read out in full is listened to for its yes only after this,
   * and in silence: the end of some other reading is not taken for it. It
   * answers nothing. Getting it wrong can only open the microphone early for
   * a request the core already marked for a spoken answer.
   */
  'host.voice.readOut': { params: z.object({ id: Id }).strict(), result: z.null() },
} satisfies Contract;

export type HostApi = typeof hostApi;

/**
 * Requests to the core that only the app's main process makes, for the voice
 * session (D-109). They are kept out of `api` on purpose: the main process
 * passes the window only methods of `api` and `hostApi`, so the page cannot
 * call these. Nor are they tools, so the model cannot either.
 */
export const voiceApi = {
  /**
   * Answers a spoken confirmation with what was heard. Refused (resolved:
   * false) unless the pending request has `spokenAnswer` or `spokenApproval`.
   * There is no "always": a spoken yes never saves a standing approval.
   */
  'approvals.resolveSpoken': {
    params: z.object({ id: Id, decision: z.enum(['approve', 'deny']) }).strict(),
    result: z.object({ resolved: z.boolean() }),
  },
  /**
   * Whether the user has switched "approve by voice" on (D-137). The main
   * process says so after its native dialog, and again each time it starts
   * the core. The core keeps it in memory only and starts with it off, so
   * anything that goes wrong leaves it off.
   */
  'voice.approval': {
    params: z.object({ on: z.boolean() }).strict(),
    result: z.object({ on: z.boolean() }),
  },
} satisfies Contract;

export type VoiceApi = typeof voiceApi;
