import { z } from 'zod';

/** Domain shapes shared by the core and every client. */

export const Effort = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
export type Effort = z.infer<typeof Effort>;

// --- Model routing ---------------------------------------------------------

/** How demanding a request is. Tiers describe the task, not a vendor's model. */
export const Tier = z.enum(['quick', 'standard', 'complex', 'deep']);
export type Tier = z.infer<typeof Tier>;

/** Which model and effort a tier uses. */
export const RoutingTable = z.record(Tier, z.object({ model: z.string().min(1).max(100), effort: Effort }));
export type RoutingTable = z.infer<typeof RoutingTable>;

/** Why a reply was produced by the model it was. */
export const RouteInfo = z.object({
  tier: Tier,
  /** manual: you chose. heuristic/classifier: chosen automatically. escalation: moved up mid-request. */
  source: z.enum(['manual', 'heuristic', 'classifier', 'escalation', 'fallback']),
  reason: z.string(),
});
export type RouteInfo = z.infer<typeof RouteInfo>;

// --- Permissions -----------------------------------------------------------

export const CapabilityId = z.enum([
  'todos.read',
  'todos.write',
  'reminders.read',
  'reminders.write',
  'birthdays.read',
  'birthdays.write',
  'files.read',
  'files.write',
  'files.delete',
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

export const Todo = z.object({
  id: z.string(),
  title: z.string(),
  notes: z.string().nullable(),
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

// --- Approvals -------------------------------------------------------------

/** What an independent model check made of a risky action. */
export const SecondOpinion = z.object({
  verdict: z.enum(['ok', 'suspicious', 'dangerous']),
  reason: z.string(),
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
  outcome: z.enum(['executed', 'denied', 'failed']),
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
   * The request moved to a different model part-way, or the provider reported
   * which model is really answering. With `restarted`, text so far is discarded.
   */
  z.object({
    type: z.literal('route_changed'),
    ...turnRef,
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
