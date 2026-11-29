import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * Database schema. After changing this file run `npm run db:generate`, which
 * writes a SQL migration and refreshes migrations.generated.ts.
 *
 * Timestamps are ISO 8601 strings. Deleting user data is a soft delete
 * (deleted_at) so that a mistaken or manipulated deletion can be undone.
 */

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  /** JSON-encoded value. */
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const capabilities = sqliteTable('capabilities', {
  id: text('id').primaryKey(),
  state: text('state', { enum: ['off', 'ask', 'auto'] }).notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const todos = sqliteTable('todos', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  notes: text('notes'),
  dueAt: text('due_at'),
  priority: text('priority', { enum: ['low', 'normal', 'high'] }).notNull().default('normal'),
  /** JSON array of strings. */
  tags: text('tags').notNull().default('[]'),
  status: text('status', { enum: ['open', 'done'] }).notNull().default('open'),
  completedAt: text('completed_at'),
  /** A link to a note. The note's text is never copied here. */
  noteId: text('note_id'),
  deletedAt: text('deleted_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const notes = sqliteTable('notes', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  body: text('body').notNull().default(''),
  deletedAt: text('deleted_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const reminders = sqliteTable('reminders', {
  id: text('id').primaryKey(),
  message: text('message').notNull(),
  fireAt: text('fire_at').notNull(),
  /** iCalendar RRULE, when the reminder repeats. */
  recurrence: text('recurrence'),
  todoId: text('todo_id'),
  status: text('status', { enum: ['scheduled', 'fired', 'cancelled'] }).notNull().default('scheduled'),
  lastFiredAt: text('last_fired_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const birthdays = sqliteTable('birthdays', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  month: integer('month').notNull(),
  day: integer('day').notNull(),
  year: integer('year'),
  notes: text('notes'),
  source: text('source', { enum: ['manual', 'google'] }).notNull().default('manual'),
  deletedAt: text('deleted_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const conversations = sqliteTable('conversations', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const messages = sqliteTable('messages', {
  id: text('id').primaryKey(),
  conversationId: text('conversation_id')
    .notNull()
    .references(() => conversations.id),
  role: text('role', { enum: ['user', 'assistant'] }).notNull(),
  text: text('text').notNull(),
  /** JSON array of tool call records. */
  toolCalls: text('tool_calls').notNull().default('[]'),
  engine: text('engine'),
  model: text('model'),
  effort: text('effort'),
  tier: text('tier'),
  routeSource: text('route_source'),
  routeReason: text('route_reason'),
  /** True when the turn read content from outside sources. */
  tainted: integer('tainted', { mode: 'boolean' }).notNull().default(false),
  status: text('status', { enum: ['complete', 'cancelled', 'error'] }).notNull().default('complete'),
  createdAt: text('created_at').notNull(),
});

/**
 * Append-only record of what the agent asked to do and what happened. Each
 * row carries a hash of its content chained to the previous row's hash, so an
 * edited or removed row is detectable.
 */
export const auditLog = sqliteTable('audit_log', {
  seq: integer('seq').primaryKey({ autoIncrement: true }),
  at: text('at').notNull(),
  kind: text('kind').notNull(),
  actor: text('actor', { enum: ['agent', 'user', 'system'] }).notNull(),
  callId: text('call_id'),
  conversationId: text('conversation_id'),
  turnId: text('turn_id'),
  /** JSON object. */
  data: text('data').notNull(),
  prevHash: text('prev_hash').notNull(),
  hash: text('hash').notNull(),
});

/**
 * Folders the agent may reach. One row of kind "workspace" at most; the rest
 * are explicit grants. Paths are stored fully resolved (no symlinks).
 */
export const folderAccess = sqliteTable('folder_access', {
  id: text('id').primaryKey(),
  kind: text('kind', { enum: ['workspace', 'grant'] }).notNull(),
  path: text('path').notNull(),
  mode: text('mode', { enum: ['read', 'read-write'] }).notNull(),
  grantedAt: text('granted_at').notNull(),
  expiresAt: text('expires_at'),
  revokedAt: text('revoked_at'),
});

/** Standing approvals created when the user chose "always allow". */
export const approvalRules = sqliteTable('approval_rules', {
  id: text('id').primaryKey(),
  tool: text('tool').notNull(),
  /** Identifies the kind of action within the tool, for example a folder. */
  scopeKey: text('scope_key').notNull(),
  label: text('label').notNull(),
  createdAt: text('created_at').notNull(),
  lastUsedAt: text('last_used_at'),
  useCount: integer('use_count').notNull().default(0),
  revokedAt: text('revoked_at'),
});

/** Work the assistant does on a schedule with nobody watching. */
export const scheduledTasks = sqliteTable('scheduled_tasks', {
  id: text('id').primaryKey(),
  kind: text('kind', { enum: ['briefing', 'custom'] }).notNull(),
  name: text('name').notNull(),
  prompt: text('prompt').notNull(),
  /** JSON: { kind: 'daily', time } or { kind: 'weekly', weekday, time }. */
  schedule: text('schedule').notNull(),
  /** JSON array of capability ids this task may use. */
  capabilities: text('capabilities').notNull(),
  tier: text('tier').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  lastRunAt: text('last_run_at'),
  nextRunAt: text('next_run_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  deletedAt: text('deleted_at'),
});

export const taskRuns = sqliteTable('task_runs', {
  id: text('id').primaryKey(),
  taskId: text('task_id').notNull(),
  taskName: text('task_name').notNull(),
  startedAt: text('started_at').notNull(),
  finishedAt: text('finished_at'),
  status: text('status', { enum: ['running', 'complete', 'error', 'skipped'] }).notNull(),
  output: text('output').notNull().default(''),
  toolCalls: text('tool_calls').notNull().default('[]'),
  model: text('model'),
  effort: text('effort'),
});

/**
 * Actions an unattended run asked for but could not approve itself. The input
 * is stored exactly as validated; approving runs that input and nothing else.
 */
export const pendingActions = sqliteTable('pending_actions', {
  id: text('id').primaryKey(),
  taskId: text('task_id'),
  taskRunId: text('task_run_id'),
  taskName: text('task_name').notNull(),
  tool: text('tool').notNull(),
  input: text('input').notNull(),
  title: text('title').notNull(),
  fields: text('fields').notNull(),
  risk: integer('risk').notNull(),
  reasons: text('reasons').notNull(),
  secondOpinion: text('second_opinion'),
  /** The run had read outside content when it asked for this. */
  tainted: integer('tainted', { mode: 'boolean' }).notNull().default(false),
  status: text('status', { enum: ['pending', 'executed', 'denied', 'failed', 'expired'] })
    .notNull()
    .default('pending'),
  detail: text('detail'),
  createdAt: text('created_at').notNull(),
  expiresAt: text('expires_at').notNull(),
  resolvedAt: text('resolved_at'),
});

/** Remembers which one-off notices went out, so none is sent twice. */
export const sentNotices = sqliteTable('sent_notices', {
  key: text('key').primaryKey(),
  sentAt: text('sent_at').notNull(),
});

/**
 * What the assistant keeps in mind about the user between conversations.
 * `removed_at` marks an item the assistant took out, which the user can
 * restore; erasing by the user deletes the row.
 */
export const memoryItems = sqliteTable('memory_items', {
  id: text('id').primaryKey(),
  content: text('content').notNull(),
  category: text('category', { enum: ['preference', 'fact', 'person', 'routine', 'other'] }).notNull(),
  source: text('source', { enum: ['assistant', 'user'] }).notNull(),
  afterOutsideContent: integer('after_outside_content', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  removedAt: text('removed_at'),
});
