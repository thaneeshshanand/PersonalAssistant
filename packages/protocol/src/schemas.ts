import { z } from 'zod';

/** Domain shapes shared by the core and every client. */

export const Effort = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
export type Effort = z.infer<typeof Effort>;

// --- Model routing ---------------------------------------------------------

/** How demanding a request is. Tiers describe the task, not a vendor's model. */
export const Tier = z.enum(['quick', 'standard', 'complex', 'deep']);
export type Tier = z.infer<typeof Tier>;

const RoutingEntry = z.object({ model: z.string().min(1).max(100), effort: Effort });

/** Which model and effort a tier uses. */
export const RoutingTable = z.record(Tier, RoutingEntry);
export type RoutingTable = z.infer<typeof RoutingTable>;

/** A routing table that may still have tiers without a model, as for a provider that was just connected. */
export const RoutingEntries = z.partialRecord(Tier, RoutingEntry);
export type RoutingEntries = z.infer<typeof RoutingEntries>;

/** Why a reply was produced by the model it was. */
export const RouteInfo = z.object({
  tier: Tier,
  /**
   * manual: you chose. heuristic/classifier: chosen automatically.
   * escalation: moved up to a more capable model mid-request.
   * handover: moved to a provider that may see calendar and file content.
   * failover: the provider that was tried first could not answer.
   */
  source: z.enum(['manual', 'heuristic', 'classifier', 'escalation', 'fallback', 'handover', 'failover']),
  reason: z.string(),
});
export type RouteInfo = z.infer<typeof RouteInfo>;

// --- Model providers -------------------------------------------------------

export const ProviderId = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
export type ProviderId = z.infer<typeof ProviderId>;

/** A company whose models can answer, and what the assistant may send it. */
export const ProviderInfo = z.object({
  id: ProviderId,
  label: z.string(),
  /** subscription: a sign-in on this computer. api-key: a key you paste in. test: scripted, never in a released build. */
  kind: z.enum(['subscription', 'api-key', 'test']),
  /** Whether a key is stored. The key itself is never sent to a client. */
  hasKey: z.boolean(),
  enabled: z.boolean(),
  /** May be sent what the assistant reads from your calendar and your files. */
  privateContent: z.boolean(),
  /** Switched on and has what it needs: a key, and a model for every level. */
  ready: z.boolean(),
  /** What is missing when it is switched on but not ready. */
  problem: z.string().nullable(),
});
export type ProviderInfo = z.infer<typeof ProviderInfo>;

// --- Permissions -----------------------------------------------------------

export const CapabilityId = z.enum([
  'todos.read',
  'todos.write',
  'reminders.read',
  'reminders.write',
  'birthdays.read',
  'birthdays.write',
  'notes.read',
  'notes.write',
  'files.read',
  'files.write',
  'files.delete',
  'memory.read',
  'memory.write',
  'calendar.read',
  'calendar.write',
  'calendar.delete',
  'calendar.invite',
]);
export type CapabilityId = z.infer<typeof CapabilityId>;

/** off: never. ask: always confirm. auto: follow the risk tiers. */
export const CapabilityState = z.enum(['off', 'ask', 'auto']);
export type CapabilityState = z.infer<typeof CapabilityState>;

export const Capability = z.object({
  id: CapabilityId,
  group: z.string(),
  label: z.string(),
  description: z.string(),
  risk: z.enum(['low', 'medium', 'high']),
  state: CapabilityState,
});
export type Capability = z.infer<typeof Capability>;

/** 0 read · 1 low write · 2 medium · 3 high · 4 forbidden. */
export const RiskTier = z.number().int().min(0).max(4);
export type RiskTier = 0 | 1 | 2 | 3 | 4;

// --- Todos, reminders, birthdays -------------------------------------------

export const Priority = z.enum(['low', 'normal', 'high']);
export type Priority = z.infer<typeof Priority>;

// What a todo, reminder or birthday may hold. The screens and the model's
// tools are both held to these, so there is one set of limits.

/** A moment in time. The offset is required so there is no guessing about time zones. */
export const DateTime = z.iso
  .datetime({ offset: true })
  .describe('ISO 8601 date-time with a UTC offset, for example 2026-03-14T09:30:00+01:00.');

/** Either a calendar day or an exact moment. */
export const DateOrDateTime = z
  .union([z.iso.date(), z.iso.datetime({ offset: true })])
  .describe(
    'Either a calendar date (YYYY-MM-DD) or an ISO 8601 date-time with a UTC offset ' +
      '(for example 2026-03-14T09:30:00+01:00).',
  );

// The longest each field may be. The screens give their fields the same
// numbers, so what can be typed is what will be accepted.
export const TODO_TITLE_LIMIT = 200;
export const TODO_NOTES_LIMIT = 2000;
export const REMINDER_MESSAGE_LIMIT = 300;
export const BIRTHDAY_NAME_LIMIT = 100;
export const BIRTHDAY_NOTES_LIMIT = 500;
export const NOTE_TITLE_LIMIT = 200;
export const NOTE_BODY_LIMIT = 10_000;

export const TodoTitle = z.string().trim().min(1).max(TODO_TITLE_LIMIT);
export const TodoNotes = z.string().trim().max(TODO_NOTES_LIMIT);
export const TodoTags = z.array(z.string().trim().min(1).max(30)).max(10);

export const ReminderMessage = z.string().trim().min(1).max(REMINDER_MESSAGE_LIMIT);

// A deliberately narrow subset of iCalendar recurrence rules.
export const RepeatRule = z
  .string()
  .trim()
  .max(200)
  .regex(/^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;[A-Z]+=[A-Z0-9,+-]+)*$/)
  .describe('iCalendar RRULE, for example FREQ=WEEKLY;BYDAY=MO or FREQ=DAILY;INTERVAL=2.');

export const BirthdayName = z.string().trim().min(1).max(BIRTHDAY_NAME_LIMIT);
export const BirthdayMonth = z.number().int().min(1).max(12);
export const BirthdayDay = z.number().int().min(1).max(31);
export const BirthdayYear = z.number().int().min(1900).max(2100);
export const BirthdayNotes = z.string().trim().max(BIRTHDAY_NOTES_LIMIT);

export const NoteTitle = z.string().trim().min(1).max(NOTE_TITLE_LIMIT);
/** Not trimmed: a note is free text, and its line breaks and spacing are the user's. */
export const NoteBody = z.string().max(NOTE_BODY_LIMIT);
/** One addition to the end of a note. */
export const NoteLine = z.string().trim().min(1).max(2000);

export const Todo = z.object({
  id: z.string(),
  title: z.string(),
  notes: z.string().nullable(),
  /** The note this todo points at (D-127). Only the link is kept; the title is read when asked. */
  note: z.object({ id: z.string(), title: z.string() }).nullable(),
  dueAt: z.string().nullable(),
  priority: Priority,
  tags: z.array(z.string()),
  status: z.enum(['open', 'done']),
  completedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Todo = z.infer<typeof Todo>;

export const Reminder = z.object({
  id: z.string(),
  message: z.string(),
  fireAt: z.string(),
  recurrence: z.string().nullable(),
  todoId: z.string().nullable(),
  status: z.enum(['scheduled', 'fired', 'cancelled']),
  /** When it last notified you; null if it has not fired yet. */
  lastFiredAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Reminder = z.infer<typeof Reminder>;

export const Birthday = z.object({
  id: z.string(),
  name: z.string(),
  month: z.number().int().min(1).max(12),
  day: z.number().int().min(1).max(31),
  year: z.number().int().nullable(),
  notes: z.string().nullable(),
  /** Next occurrence as a calendar date, YYYY-MM-DD. */
  nextOccurrence: z.string(),
  daysUntil: z.number().int().nonnegative(),
  /** Age on the next occurrence, when the birth year is known. */
  turning: z.number().int().nullable(),
});
export type Birthday = z.infer<typeof Birthday>;

export const Note = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Note = z.infer<typeof Note>;

/** A note without its text, for lists. */
export const NoteSummary = Note.omit({ body: true });
export type NoteSummary = z.infer<typeof NoteSummary>;

// --- Approvals -------------------------------------------------------------

/** What an independent model check made of a risky action. */
export const SecondOpinion = z.object({
  verdict: z.enum(['ok', 'suspicious', 'dangerous']),
  reason: z.string(),
  /** The provider whose model gave the opinion, when the check could be made. */
  provider: z.string().optional(),
});
export type SecondOpinion = z.infer<typeof SecondOpinion>;

export const ApprovalRequest = z.object({
  id: z.string(),
  conversationId: z.string().nullable(),
  turnId: z.string().nullable(),
  tool: z.string(),
  /** Plain-language description built by trusted code from the tool arguments. */
  title: z.string(),
  fields: z.array(z.object({ label: z.string(), value: z.string() })),
  risk: RiskTier,
  reasons: z.array(z.string()),
  /**
   * When set, the user may choose to allow this kind of action from now on;
   * the text says exactly what would be allowed. Null for anything high-risk
   * or raised by circumstances such as outside content.
   */
  alwaysAllowLabel: z.string().nullable(),
  /** Null when no independent check was run for this action. */
  secondOpinion: SecondOpinion.nullable(),
  /**
   * True only for a change from a spoken turn that would have run without
   * asking had it been typed (D-109). Only then may a spoken yes answer it;
   * everything else needs a click. Decided by the core, never by a client.
   */
  spokenAnswer: z.boolean(),
  /**
   * True only for a request from a spoken turn that needs asking even when
   * typed, while the user has "approve by voice" switched on (D-137). It is
   * then read out in full and a spoken yes may answer it; its buttons still
   * work. Decided by the core, never by a client.
   */
  spokenApproval: z.boolean(),
  createdAt: z.string(),
  expiresAt: z.string(),
});
export type ApprovalRequest = z.infer<typeof ApprovalRequest>;

/** A standing approval the user gave with "always allow". */
export const ApprovalRule = z.object({
  id: z.string(),
  tool: z.string(),
  label: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  useCount: z.number().int().nonnegative(),
});
export type ApprovalRule = z.infer<typeof ApprovalRule>;

// --- Folders ---------------------------------------------------------------

export const FolderMode = z.enum(['read', 'read-write']);
export type FolderMode = z.infer<typeof FolderMode>;

/** A folder the agent may reach: the workspace, or one the user granted explicitly. */
export const FolderAccess = z.object({
  id: z.string(),
  kind: z.enum(['workspace', 'grant']),
  path: z.string(),
  mode: FolderMode,
  grantedAt: z.string(),
  expiresAt: z.string().nullable(),
});
export type FolderAccess = z.infer<typeof FolderAccess>;

export const ApprovalOutcome = z.enum(['approved', 'denied', 'expired', 'cancelled']);
export type ApprovalOutcome = z.infer<typeof ApprovalOutcome>;

// --- Chat ------------------------------------------------------------------

export const ToolCallRecord = z.object({
  callId: z.string(),
  tool: z.string(),
  title: z.string(),
  /** queued: an unattended run left it in the inbox for the user to approve. */
  outcome: z.enum(['executed', 'denied', 'failed', 'queued']),
  risk: RiskTier,
  /** Why it was denied or how it failed; absent on success. */
  detail: z.string().nullable(),
});
export type ToolCallRecord = z.infer<typeof ToolCallRecord>;

export const ChatMessage = z.object({
  id: z.string(),
  conversationId: z.string(),
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  toolCalls: z.array(ToolCallRecord),
  engine: z.string().nullable(),
  /** The model that actually answered, as reported by the provider. */
  model: z.string().nullable(),
  effort: Effort.nullable(),
  route: RouteInfo.nullable(),
  status: z.enum(['complete', 'cancelled', 'error']),
  createdAt: z.string(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

const turnRef = { conversationId: z.string(), turnId: z.string() };

export const ChatEvent = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('turn_started'),
    ...turnRef,
    userMessage: ChatMessage,
    engine: z.string(),
    model: z.string(),
    effort: Effort,
    route: RouteInfo,
  }),
  /**
   * The request moved to a different model or provider part-way, or the
   * provider reported which model is really answering. With `restarted`, text
   * so far is discarded.
   */
  z.object({
    type: z.literal('route_changed'),
    ...turnRef,
    engine: z.string(),
    model: z.string(),
    effort: Effort,
    route: RouteInfo,
    restarted: z.boolean(),
  }),
  z.object({ type: z.literal('text_delta'), ...turnRef, text: z.string() }),
  z.object({
    type: z.literal('tool_started'),
    ...turnRef,
    callId: z.string(),
    tool: z.string(),
    title: z.string(),
  }),
  z.object({ type: z.literal('tool_finished'), ...turnRef, call: ToolCallRecord }),
  z.object({ type: z.literal('turn_finished'), ...turnRef, message: ChatMessage }),
]);
export type ChatEvent = z.infer<typeof ChatEvent>;

export const ConversationSummary = z.object({
  id: z.string(),
  title: z.string(),
  updatedAt: z.string(),
});
export type ConversationSummary = z.infer<typeof ConversationSummary>;

// --- Activity log ----------------------------------------------------------

export const ActivityEntry = z.object({
  seq: z.number().int(),
  at: z.string(),
  kind: z.string(),
  actor: z.enum(['agent', 'user', 'system']),
  callId: z.string().nullable(),
  conversationId: z.string().nullable(),
  turnId: z.string().nullable(),
  data: z.record(z.string(), z.unknown()),
});
export type ActivityEntry = z.infer<typeof ActivityEntry>;

// --- Background work -------------------------------------------------------

const TimeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour HH:MM.');

/** When a scheduled task runs, in the computer's local time. */
export const TaskSchedule = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('daily'), time: TimeOfDay }),
  /** weekday: 0 is Sunday, 6 is Saturday. */
  z.object({ kind: z.literal('weekly'), weekday: z.number().int().min(0).max(6), time: TimeOfDay }),
]);
export type TaskSchedule = z.infer<typeof TaskSchedule>;

/** Something the assistant does on a schedule with nobody watching. */
export const ScheduledTask = z.object({
  id: z.string(),
  /** The daily briefing is built in; everything else is yours. */
  kind: z.enum(['briefing', 'custom']),
  name: z.string(),
  prompt: z.string(),
  schedule: TaskSchedule,
  /** The only capabilities this task may use. Never wider than Permissions allows. */
  capabilities: z.array(CapabilityId),
  tier: Tier,
  enabled: z.boolean(),
  lastRunAt: z.string().nullable(),
  nextRunAt: z.string().nullable(),
});
export type ScheduledTask = z.infer<typeof ScheduledTask>;

export const TaskRun = z.object({
  id: z.string(),
  taskId: z.string(),
  taskName: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  status: z.enum(['running', 'complete', 'error', 'skipped']),
  /** What the assistant reported. */
  output: z.string(),
  toolCalls: z.array(ToolCallRecord),
  model: z.string().nullable(),
  effort: Effort.nullable(),
  /** How many actions this run left waiting for your approval. */
  queued: z.number().int().nonnegative(),
});
export type TaskRun = z.infer<typeof TaskRun>;

/**
 * An action an unattended run wanted to take but could not approve for itself.
 * It waits here; approving it runs exactly this stored action, nothing else.
 */
export const PendingAction = z.object({
  id: z.string(),
  taskName: z.string(),
  tool: z.string(),
  title: z.string(),
  fields: z.array(z.object({ label: z.string(), value: z.string() })),
  risk: RiskTier,
  reasons: z.array(z.string()),
  secondOpinion: SecondOpinion.nullable(),
  createdAt: z.string(),
  expiresAt: z.string(),
});
export type PendingAction = z.infer<typeof PendingAction>;

export const BackgroundSettings = z.object({
  /** Notify a week before and on the day of each saved birthday. */
  birthdayNotices: z.boolean(),
});
export type BackgroundSettings = z.infer<typeof BackgroundSettings>;

// --- Google Calendar -------------------------------------------------------

/** What the assistant was allowed at Google when the calendar was connected. */
export const CalendarAccess = z.enum(['read', 'read-write']);
export type CalendarAccess = z.infer<typeof CalendarAccess>;

export const GoogleStatus = z.object({
  /** An OAuth client has been entered. */
  hasClient: z.boolean(),
  connected: z.boolean(),
  /** The connected account, as its primary calendar is named (an email address). */
  account: z.string().nullable(),
  access: CalendarAccess.nullable(),
  /** A sign-in is waiting for the user to finish in the browser. */
  connecting: z.boolean(),
  /** Set when Google has stopped accepting the stored sign-in. */
  problem: z.string().nullable(),
});
export type GoogleStatus = z.infer<typeof GoogleStatus>;

/**
 * One calendar event. Its text may have been written by anyone who can send
 * an invitation, so clients show it as plain text and the model sees it fenced.
 */
export const CalendarEvent = z.object({
  id: z.string(),
  calendarId: z.string(),
  calendarName: z.string(),
  title: z.string(),
  /** An ISO date-time with offset, or a YYYY-MM-DD date for an all-day event. */
  start: z.string(),
  /** For an all-day event, the last day it covers. */
  end: z.string(),
  allDay: z.boolean(),
  location: z.string().nullable(),
  description: z.string().nullable(),
  /** Who created it, when that is someone else. */
  organizer: z.string().nullable(),
  organizedByMe: z.boolean(),
  /** Other people on the event. */
  guests: z.array(z.string()),
  repeating: z.boolean(),
});
export type CalendarEvent = z.infer<typeof CalendarEvent>;

export const TodaySummary = z.object({
  /** Local calendar date, YYYY-MM-DD. */
  date: z.string(),
  /** Open todos that are due today or overdue. */
  todos: z.array(Todo),
  /** Reminders due today, plus any that fired and were not snoozed. */
  reminders: z.array(Reminder),
  /** Birthdays in the next seven days. */
  birthdays: z.array(Birthday),
  /** The most recent daily briefing, if it ran today. */
  briefing: TaskRun.nullable(),
  /** Actions waiting for approval. */
  inboxCount: z.number().int().nonnegative(),
  /** Today's calendar events; null when no calendar is connected. */
  events: z.array(CalendarEvent).nullable(),
  /** Why the calendar could not be read just now, if it could not. */
  calendarProblem: z.string().nullable(),
});
export type TodaySummary = z.infer<typeof TodaySummary>;

// --- Memory ----------------------------------------------------------------

export const MemoryCategory = z.enum(['preference', 'fact', 'person', 'routine', 'other']);
export type MemoryCategory = z.infer<typeof MemoryCategory>;

/** One thing the assistant keeps in mind about you between conversations. */
export const MemoryItem = z.object({
  id: z.string(),
  content: z.string(),
  category: MemoryCategory,
  /** Who wrote it down: the assistant during a conversation, or you on the Memory screen. */
  source: z.enum(['assistant', 'user']),
  /** Saved in a request that had read outside content; you approved it at the time. */
  afterOutsideContent: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type MemoryItem = z.infer<typeof MemoryItem>;
