import { randomUUID } from 'node:crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import {
  RpcError,
  type CapabilityId,
  type Effort,
  type ScheduledTask,
  type TaskRun,
  type TaskSchedule,
  type Tier,
  type ToolCallRecord,
} from '@assistant/protocol';
import { schema, type Db } from '../db/drizzle';
import type { EngineTool } from '../engines/engine';
import type { ToolGateway, TurnContext } from '../gateway/gateway';
import type { Clock, Notifier } from '../ports';
import { localDate, nextRun } from '../scheduler/schedule';
import type { AclStore } from '../security/acl';
import type { AuditLog } from '../security/audit';
import { holdsPrivateContent } from '../security/capabilities';
import type { InboxStore } from '../security/inbox';
import type { MemoryStore } from '../stores/memory';
import { engineTools, promptContext } from './context';
import { buildSystemPrompt, unattendedNote } from './prompts';
import type { Candidate, ProviderRegistry } from './providers';

/** A scheduled run is stopped if it takes longer than this. */
export const TASK_RUN_TIMEOUT_MS = 3 * 60_000;
/** A run missed by more than this (computer off, app closed) is skipped, not run late. */
export const MAX_LATENESS_MS = 6 * 3_600_000;

const BRIEFING_PROMPT =
  'Prepare my morning briefing. Cover: todos that are overdue or due today, reminders set for today, ' +
  'and birthdays in the next seven days. Keep it to a few short lines. If there is nothing to report, say so in one line.';
const BRIEFING_CAPABILITIES: CapabilityId[] = ['todos.read', 'reminders.read', 'birthdays.read'];

type TaskRow = typeof schema.scheduledTasks.$inferSelect;
type RunRow = typeof schema.taskRuns.$inferSelect;

/** What a run has gathered so far. It outlives each attempt, so the last one is what gets stored. */
interface Run {
  output: string;
  status: TaskRun['status'];
  /** The model the provider says answered, when it names one. */
  answeredBy: string | null;
  route: { model: string; effort: Effort } | null;
  toolCalls: ToolCallRecord[];
  state: TurnContext['state'];
}

export interface TaskInput {
  id?: string | undefined;
  name: string;
  prompt: string;
  schedule: TaskSchedule;
  capabilities: CapabilityId[];
  tier: Tier;
  enabled: boolean;
}

export interface TaskDeps {
  db: Db;
  clock: Clock;
  providers: ProviderRegistry;
  gateway: ToolGateway;
  acl: AclStore;
  audit: AuditLog;
  inbox: InboxStore;
  memory: MemoryStore;
  promptNotes?: (() => string[]) | undefined;
  notifier: Notifier;
  onChanged(): void;
  onInternalError(error: unknown, context: string): void;
  runTimeoutMs?: number | undefined;
}

/**
 * Scheduled tasks: work the assistant does at set times with nobody watching.
 *
 * A task is created and changed only through the client API. When it runs it
 * may use just the capabilities it was given, every change it wants to make is
 * left in the inbox for approval, and it is stopped after a fixed time.
 */
export class TaskService {
  readonly #deps: TaskDeps;
  readonly #controllers = new Set<AbortController>();
  /** Runs happen one at a time, in the order they were started. */
  #queue: Promise<void> = Promise.resolve();
  /** Set at shutdown: runs stop and nothing further is written. */
  #closed = false;

  constructor(deps: TaskDeps) {
    this.#deps = deps;
    this.#ensureBriefing();
  }

  list(): ScheduledTask[] {
    return this.#rows().map(toTask);
  }

  save(input: TaskInput): ScheduledTask {
    const { db, clock } = this.#deps;
    const now = clock.now();
    const stamp = now.toISOString();
    const fields = {
      name: input.name,
      prompt: input.prompt,
      schedule: JSON.stringify(input.schedule),
      capabilities: JSON.stringify([...new Set(input.capabilities)]),
      tier: input.tier,
      enabled: input.enabled,
      nextRunAt: input.enabled ? nextRun(input.schedule, now).toISOString() : null,
      updatedAt: stamp,
    };

    if (input.id === undefined) {
      const row: TaskRow = {
        id: randomUUID(),
        kind: 'custom',
        ...fields,
        lastRunAt: null,
        createdAt: stamp,
        deletedAt: null,
      };
      db.insert(schema.scheduledTasks).values(row).run();
      this.#deps.onChanged();
      return toTask(row);
    }

    const existing = this.#require(input.id);
    db.update(schema.scheduledTasks).set(fields).where(eq(schema.scheduledTasks.id, existing.id)).run();
    this.#deps.onChanged();
    return toTask({ ...existing, ...fields });
  }

  remove(id: string): ScheduledTask {
    const row = this.#require(id);
    const stamp = this.#deps.clock.now().toISOString();
    this.#deps.db
      .update(schema.scheduledTasks)
      .set({ deletedAt: stamp, enabled: false, nextRunAt: null, updatedAt: stamp })
      .where(eq(schema.scheduledTasks.id, id))
      .run();
    this.#deps.onChanged();
    return toTask(row);
  }

  /** Brings the daily briefing back after it was deleted: the same task, switched on. */
  restoreBriefing(): ScheduledTask {
    const row = this.#briefing();
    if (!row) throw new RpcError('not_found', 'There is no daily briefing to restore.');
    if (row.deletedAt === null) throw new RpcError('refused', 'The daily briefing is already there.');
    const now = this.#deps.clock.now();
    const fields = {
      deletedAt: null,
      enabled: true,
      nextRunAt: nextRun(JSON.parse(row.schedule) as TaskSchedule, now).toISOString(),
      updatedAt: now.toISOString(),
    };
    this.#deps.db.update(schema.scheduledTasks).set(fields).where(eq(schema.scheduledTasks.id, row.id)).run();
    this.#deps.onChanged();
    return toTask({ ...row, ...fields });
  }

  runs(taskId: string | undefined, limit: number): TaskRun[] {
    const rows = this.#deps.db
      .select()
      .from(schema.taskRuns)
      .where(taskId === undefined ? undefined : eq(schema.taskRuns.taskId, taskId))
      .orderBy(desc(schema.taskRuns.startedAt))
      .limit(limit)
      .all();
    return rows.map((row) => this.#toRun(row));
  }

  /** Today's most recent finished briefing, for the Today screen. */
  latestBriefing(): TaskRun | null {
    const briefing = this.#rows().find((row) => row.kind === 'briefing');
    if (!briefing) return null;
    const today = localDate(this.#deps.clock.now());
    const run = this.runs(briefing.id, 5).find(
      (candidate) => candidate.status === 'complete' && localDate(new Date(candidate.startedAt)) === today,
    );
    return run ?? null;
  }

  /** Starts a task straight away, at the user's request. */
  runNow(id: string): string {
    const row = this.#require(id);
    if (this.#deps.acl.paused()) throw new RpcError('paused', 'The assistant is paused. Resume it to run tasks.');
    return this.#enqueue(row);
  }

  /** Starts every enabled task whose time has come. Called by the scheduler. */
  startDue(): void {
    const { db, clock } = this.#deps;
    const now = clock.now();
    for (const row of this.#rows()) {
      if (!row.enabled || row.nextRunAt === null || new Date(row.nextRunAt).getTime() > now.getTime()) continue;
      const lateBy = now.getTime() - new Date(row.nextRunAt).getTime();
      // Move the schedule on first, so a slow or failing run can never fire twice.
      db.update(schema.scheduledTasks)
        .set({ nextRunAt: nextRun(toTask(row).schedule, now).toISOString() })
        .where(eq(schema.scheduledTasks.id, row.id))
        .run();

      if (this.#deps.acl.paused()) this.#recordSkipped(row, 'Skipped: the assistant was paused.');
      else if (lateBy > MAX_LATENESS_MS) this.#recordSkipped(row, 'Skipped: the computer was off or asleep at the scheduled time.');
      else this.#enqueue(row);
    }
  }

  /** Stops any run in progress. Used when the assistant is paused. */
  cancelAll(): void {
    for (const controller of this.#controllers) controller.abort();
  }

  /** Stops everything for good, before the database closes. */
  shutdown(): void {
    this.#closed = true;
    this.cancelAll();
  }

  /** Resolves once no run is in progress or waiting. */
  idle(): Promise<void> {
    return this.#queue;
  }

  #enqueue(row: TaskRow): string {
    const runId = randomUUID();
    const startedAt = this.#deps.clock.now().toISOString();
    this.#deps.db
      .insert(schema.taskRuns)
      .values({
        id: runId,
        taskId: row.id,
        taskName: row.name,
        startedAt,
        finishedAt: null,
        status: 'running',
        output: '',
        toolCalls: '[]',
        model: null,
        effort: null,
      })
      .run();
    this.#deps.onChanged();
    this.#queue = this.#queue.then(() =>
      this.#execute(row, runId).catch((error: unknown) => this.#deps.onInternalError(error, 'Scheduled task failed')),
    );
    return runId;
  }

  async #execute(row: TaskRow, runId: string): Promise<void> {
    if (this.#closed) return;
    const { providers, audit } = this.#deps;
    const task = toTask(row);
    const controller = new AbortController();
    this.#controllers.add(controller);
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(this.#deps.runTimeoutMs ?? TASK_RUN_TIMEOUT_MS),
    ]);

    // A task that may read the calendar or files runs only on a provider that
    // may see what it reads. With nobody watching there is no handing over
    // part-way, so this is settled before the run starts.
    const needPrivate = task.capabilities.some(holdsPrivateContent);
    const candidates = providers.candidates({ needPrivate });

    const run: Run = {
      output: '',
      status: 'complete',
      answeredBy: null,
      route: null,
      toolCalls: [],
      state: { tainted: false, writes: 0, private: false },
    };
    if (candidates.length === 0) {
      run.status = 'error';
      run.output = providers.whyNone({ needPrivate });
    }

    try {
      for (const [index, candidate] of candidates.entries()) {
        const failedUntouched = await this.#attempt(task, runId, candidate, run, { signal, controller });
        // A provider that failed before saying or doing anything is replaced by the next in line.
        if (!failedUntouched || signal.aborted || index === candidates.length - 1) break;
        audit.append({
          kind: 'route.failover',
          actor: 'system',
          conversationId: conversationOf(task),
          turnId: runId,
          data: { from: candidate.label, to: candidates[index + 1]!.label, reason: run.output },
        });
      }
    } catch (error) {
      this.#deps.onInternalError(error, `Scheduled task "${task.name}" failed`);
      run.status = 'error';
      run.output = run.output || 'The task could not be completed.';
    } finally {
      this.#controllers.delete(controller);
    }
    // Shut down mid-run: the database is closing, so the run is left as it was.
    if (this.#closed) return;

    await this.#record(task, runId, run);
  }

  /**
   * One try at the task by one provider. It says whether the provider failed
   * before saying or doing anything, which is the only time another may try.
   */
  async #attempt(
    task: ScheduledTask,
    runId: string,
    candidate: Candidate,
    run: Run,
    stop: { signal: AbortSignal; controller: AbortController },
  ): Promise<boolean> {
    const { clock, gateway, acl } = this.#deps;
    const route = candidate.table[task.tier];
    run.route = route;
    const context: TurnContext = {
      conversationId: conversationOf(task),
      turnId: runId,
      userRequest: task.prompt,
      mode: 'unattended',
      engine: candidate.id,
      engineLabel: candidate.label,
      model: route.model,
      effort: route.effort,
      privateContent: candidate.privateContent,
      signal: stop.signal,
      state: run.state,
      task: { id: task.id, runId, name: task.name, capabilities: new Set(task.capabilities) },
      onToolStarted: () => {},
      onToolFinished: (call) => run.toolCalls.push(call),
    };
    const tools: EngineTool[] = engineTools(gateway.available(context));

    run.output = '';
    run.status = 'complete';
    run.answeredBy = null;
    let failedUntouched = false;
    const events = candidate.engine.runTurn({
      systemPrompt:
        buildSystemPrompt(
          promptContext(
            { clock, acl, memory: this.#deps.memory, promptNotes: this.#deps.promptNotes },
            context.task?.capabilities,
          ),
        ) +
        unattendedNote(task.name),
      history: [],
      userMessage: task.prompt,
      model: route.model,
      effort: route.effort,
      tools,
      executeTool: (name, input) => gateway.execute(name, input, context),
      signal: stop.signal,
    });
    for await (const event of events) {
      if (event.type === 'text_delta') run.output += event.text;
      else if (event.type === 'model_resolved') run.answeredBy = event.model;
      else if (event.reason === 'error') {
        run.status = 'error';
        failedUntouched = run.output === '' && run.toolCalls.length === 0;
        run.output = run.output || (event.error ?? 'The task could not be completed.');
      } else if (event.reason === 'cancelled') {
        run.status = 'error';
        run.output =
          run.output ||
          (stop.controller.signal.aborted ? 'Stopped because the assistant was paused.' : 'Stopped: the task took too long.');
      } else if (event.reason === 'turn_limit') {
        run.output = `${run.output}\n\nStopped: the task needed too many steps.`.trim();
      }
    }
    return failedUntouched;
  }

  /** Stores how the run ended, logs it, and tells the user. */
  async #record(task: ScheduledTask, runId: string, run: Run): Promise<void> {
    const { db, clock, audit, inbox, notifier } = this.#deps;
    const { status, output } = run;
    const finishedAt = clock.now().toISOString();
    db.update(schema.taskRuns)
      .set({
        finishedAt,
        status,
        output,
        toolCalls: JSON.stringify(run.toolCalls),
        model: run.answeredBy ?? run.route?.model ?? null,
        effort: run.route?.effort ?? null,
      })
      .where(eq(schema.taskRuns.id, runId))
      .run();
    db.update(schema.scheduledTasks).set({ lastRunAt: finishedAt }).where(eq(schema.scheduledTasks.id, task.id)).run();

    const queued = inbox.queuedBy(runId);
    audit.append({
      kind: 'task.run',
      actor: 'system',
      conversationId: conversationOf(task),
      turnId: runId,
      data: { task: task.name, status, queued },
    });
    this.#deps.onChanged();

    const waiting = queued === 0 ? '' : `${queued} ${queued === 1 ? 'action is' : 'actions are'} waiting for your approval. `;
    await notifier
      .show({
        title: status === 'complete' ? task.name : `${task.name} did not finish`,
        body: clip(waiting + (plain(output) || 'Finished with nothing to report.'), 400),
        about: queued > 0 ? { kind: 'inbox' } : { kind: 'task' },
      })
      .catch((error: unknown) => this.#deps.onInternalError(error, 'Could not show a notification'));
  }

  #recordSkipped(row: TaskRow, why: string): void {
    const stamp = this.#deps.clock.now().toISOString();
    this.#deps.db
      .insert(schema.taskRuns)
      .values({
        id: randomUUID(),
        taskId: row.id,
        taskName: row.name,
        startedAt: stamp,
        finishedAt: stamp,
        status: 'skipped',
        output: why,
        toolCalls: '[]',
        model: null,
        effort: null,
      })
      .run();
    this.#deps.onChanged();
  }

  /** The briefing's row, deleted or not. */
  #briefing(): TaskRow | undefined {
    return this.#deps.db.select().from(schema.scheduledTasks).where(eq(schema.scheduledTasks.kind, 'briefing')).get();
  }

  #ensureBriefing(): void {
    // A briefing you deleted stays deleted: it is made only where there has never been one.
    if (this.#briefing()) return;
    const now = this.#deps.clock.now();
    const schedule: TaskSchedule = { kind: 'daily', time: '08:00' };
    this.#deps.db
      .insert(schema.scheduledTasks)
      .values({
        id: randomUUID(),
        kind: 'briefing',
        name: 'Daily briefing',
        prompt: BRIEFING_PROMPT,
        schedule: JSON.stringify(schedule),
        capabilities: JSON.stringify(BRIEFING_CAPABILITIES),
        tier: 'standard',
        enabled: true,
        lastRunAt: null,
        nextRunAt: nextRun(schedule, now).toISOString(),
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
        deletedAt: null,
      })
      .run();
  }

  #rows(): TaskRow[] {
    return this.#deps.db
      .select()
      .from(schema.scheduledTasks)
      .where(isNull(schema.scheduledTasks.deletedAt))
      .all()
      .sort((a, b) => (a.kind === b.kind ? a.createdAt.localeCompare(b.createdAt) : a.kind === 'briefing' ? -1 : 1));
  }

  #require(id: string): TaskRow {
    const row = this.#deps.db
      .select()
      .from(schema.scheduledTasks)
      .where(and(eq(schema.scheduledTasks.id, id), isNull(schema.scheduledTasks.deletedAt)))
      .get();
    if (!row) throw new RpcError('not_found', 'That task does not exist.');
    return row;
  }

  #toRun(row: RunRow): TaskRun {
    return {
      id: row.id,
      taskId: row.taskId,
      taskName: row.taskName,
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
      status: row.status,
      output: row.output,
      toolCalls: JSON.parse(row.toolCalls) as ToolCallRecord[],
      model: row.model,
      effort: row.effort as Effort | null,
      queued: this.#deps.inbox.queuedBy(row.id),
    };
  }
}

/** A task has no chat, so its runs are logged and checked under this name instead. */
function conversationOf(task: ScheduledTask): string {
  return `task:${task.id}`;
}

function toTask(row: TaskRow): ScheduledTask {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    prompt: row.prompt,
    schedule: JSON.parse(row.schedule) as TaskSchedule,
    capabilities: JSON.parse(row.capabilities) as CapabilityId[],
    tier: row.tier as Tier,
    enabled: row.enabled,
    lastRunAt: row.lastRunAt,
    nextRunAt: row.nextRunAt,
  };
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** Notifications show plain text, so the commonest markdown marks are dropped. */
function plain(text: string): string {
  return text
    .replace(/[*_`#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
