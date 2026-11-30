import { useState, type FormEvent } from 'react';
import {
  TASK_NAME_LIMIT,
  TASK_PROMPT_LIMIT,
  type BackgroundSettings,
  type Capability,
  type CapabilityId,
  type PendingAction,
  type ScheduledTask,
  type TaskRun,
  type TaskSchedule,
  type Tier,
} from '@assistant/protocol';
import { ActionFields, SecondOpinionLine } from '../components/ApprovalCard';
import { Markdown } from '../components/Markdown';
import { TIERS } from '../components/RoutingSettings';
import { core } from '../lib/core';
import { errorMessage, formatWhen, riskLabel, riskLevel, scheduleText } from '../lib/format';
import { useList } from '../lib/useList';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * Work the assistant does without you watching, and the inbox where anything
 * it wanted to change waits for your decision.
 */
export function AutomationsPage({ paused }: { paused: boolean }) {
  const inbox = useList<PendingAction>('inbox', async () => (await core.call('inbox.list', {})).actions);
  const tasks = useList<ScheduledTask>('tasks', async () => (await core.call('tasks.list', {})).tasks);
  const runs = useList<TaskRun>(['tasks', 'inbox'], async () => (await core.call('tasks.runs', { limit: 50 })).runs);
  const capabilities = useList<Capability>(
    'permissions',
    async () => (await core.call('permissions.list', {})).capabilities,
  );
  const settings = useList<BackgroundSettings>('activity', async () => [await core.call('background.get', {})]);
  const [editing, setEditing] = useState<ScheduledTask | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fail = (cause: unknown): void => setError(errorMessage(cause));

  const latestRun = (taskId: string): TaskRun | undefined => runs.items.find((run) => run.taskId === taskId);
  const notices = settings.items[0]?.birthdayNotices ?? true;

  return (
    <div className="page">
      <h1 className="page-title">Automations</h1>
      <p className="mt-3 text-muted">
        Scheduled tasks run with nobody watching. They can read what you allow, but anything they want to change
        waits below for your approval.
      </p>
      {paused && (
        <p className="callout mt-4" role="status">
          The assistant is paused. Scheduled tasks do not run until you resume it. Reminders still notify you.
        </p>
      )}
      {error && (
        <p className="mt-3 text-bad" role="alert">
          {error}
        </p>
      )}

      <section className="mt-7" aria-label="Waiting for your approval">
        <h2 className="section-title">Waiting for your approval ({inbox.items.length})</h2>
        {inbox.items.length === 0 ? (
          <p className="mt-2 text-muted">Nothing is waiting.</p>
        ) : (
          inbox.items.map((action) => <InboxCard key={action.id} action={action} />)
        )}
      </section>

      <section className="mt-8" aria-label="Scheduled tasks">
        <div className="flex items-center justify-between">
          <h2 className="section-title">Scheduled tasks</h2>
          {editing === null && (
            <span className="flex flex-wrap justify-end gap-2">
              {/* The built-in briefing can be deleted like any task; this brings the same one back. */}
              {!tasks.loading && !tasks.items.some((task) => task.kind === 'briefing') && (
                <button
                  type="button"
                  onClick={() => void core.call('tasks.restoreBriefing', {}).catch(fail)}
                  className="btn btn-sm"
                >
                  Restore daily briefing
                </button>
              )}
              <button type="button" onClick={() => setEditing('new')} className="btn btn-sm">
                New task
              </button>
            </span>
          )}
        </div>

        {editing !== null && (
          <TaskForm
            task={editing === 'new' ? null : editing}
            capabilities={capabilities.items}
            onDone={() => setEditing(null)}
            onError={fail}
          />
        )}

        <ul className="mt-3 space-y-4" data-testid="task-list">
          {tasks.items.map((task) => (
            <TaskCard
              key={task.id}
              task={task}
              run={latestRun(task.id)}
              capabilities={capabilities.items}
              paused={paused}
              onEdit={() => setEditing(task)}
              onError={fail}
            />
          ))}
        </ul>
      </section>

      <section className="mt-8" aria-label="Notices">
        <h2 className="section-title">Notices</h2>
        <label className="sheet mt-2 flex items-center gap-3">
          <input
            type="checkbox"
            checked={notices}
            onChange={(event) =>
              void core
                .call('background.set', { birthdayNotices: event.target.checked })
                .then(settings.reload)
                .catch(fail)
            }
          />
          <span>
            Birthday notices
            <span className="meta block">A week before and on the day, after 8 in the morning.</span>
          </span>
        </label>
      </section>
    </div>
  );
}

/** One action an unattended run wanted to take. Approving runs exactly what is shown here. */
function InboxCard({ action }: { action: PendingAction }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const answer = (decision: 'approve' | 'deny'): void => {
    setBusy(true);
    setProblem(null);
    core
      .call('inbox.resolve', { id: action.id, decision })
      .then((result) => {
        if (result.outcome === 'failed') setProblem(result.detail ?? 'That could not be done.');
      })
      .catch((cause: unknown) => setProblem(errorMessage(cause)))
      .finally(() => setBusy(false));
  };

  return (
    <div className="hachure mt-4">
      <div className="ask flex flex-col gap-2.5" data-risk={riskLevel(action.risk)} data-testid="inbox-card">
        <div className="flex items-center justify-between gap-4">
          <p className="ask-kicker">
            From "{action.taskName}" · {formatWhen(action.createdAt)}
          </p>
          <span className="tag tag-tilt" data-tone={riskLevel(action.risk)}>
            {riskLabel(action.risk)}
          </span>
        </div>
        <p className="ask-title selectable">{action.title}</p>
        <ActionFields fields={action.fields} />
        {action.reasons.length > 0 && (
          <p>
            Why it is waiting: <span className="text-muted">{action.reasons.join(' ')}</span>
          </p>
        )}
        {action.secondOpinion && <SecondOpinionLine opinion={action.secondOpinion} />}
        {problem && (
          <p className="text-bad" role="alert">
            Not done: {problem} It is still here, so you can try again or decline it.
          </p>
        )}
        <div className="mt-1 flex flex-wrap gap-3">
          <button type="button" disabled={busy} onClick={() => answer('approve')} className="btn btn-primary">
            Approve
          </button>
          <button type="button" disabled={busy} onClick={() => answer('deny')} className="btn btn-danger">
            Decline
          </button>
        </div>
      </div>
    </div>
  );
}

function TaskCard(props: {
  task: ScheduledTask;
  run: TaskRun | undefined;
  capabilities: Capability[];
  paused: boolean;
  onEdit: () => void;
  onError: (cause: unknown) => void;
}) {
  const { task, run } = props;
  const labelOf = (id: CapabilityId): string =>
    props.capabilities.find((capability) => capability.id === id)?.label ?? id;

  const toggle = (enabled: boolean): void => {
    core
      .call('tasks.save', {
        id: task.id,
        name: task.name,
        prompt: task.prompt,
        schedule: task.schedule,
        capabilities: task.capabilities,
        tier: task.tier,
        enabled,
      })
      .catch(props.onError);
  };

  return (
    <li className="sheet px-5 py-4" data-testid="task-card" data-task={task.name}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-lg">{task.name}</p>
          <p className="meta">
            {scheduleText(task.schedule)} · {task.tier} level
            {task.enabled && task.nextRunAt ? ` · next ${formatWhen(task.nextRunAt)}` : ' · switched off'}
          </p>
        </div>
        <label className="flex shrink-0 items-center gap-2 text-sm text-muted">
          <input
            type="checkbox"
            checked={task.enabled}
            onChange={(event) => toggle(event.target.checked)}
            aria-label={`${task.name}: enabled`}
          />
          On
        </label>
      </div>

      <p className="selectable mt-2 text-muted">{task.prompt}</p>
      <p className="meta mt-2">
        May use: {task.capabilities.length === 0 ? 'nothing' : task.capabilities.map(labelOf).join(', ')}
      </p>

      {run && (
        <div className="mt-3 border-l-2 border-dashed border-line py-1 pl-4" data-testid="task-run" data-status={run.status}>
          <p className="meta">
            {run.status === 'running'
              ? 'Running now…'
              : `Last run ${formatWhen(run.startedAt)} · ${run.status === 'complete' ? 'finished' : run.status === 'skipped' ? 'skipped' : 'did not finish'}`}
            {run.queued > 0 && ` · ${run.queued} waiting for approval`}
          </p>
          {run.output && (
            <div className="mt-1">
              <Markdown text={run.output} />
            </div>
          )}
        </div>
      )}

      <div className="mt-3 flex gap-2">
        <button
          type="button"
          disabled={props.paused || run?.status === 'running'}
          onClick={() => void core.call('tasks.runNow', { id: task.id }).catch(props.onError)}
          className="btn btn-sm"
        >
          Run now
        </button>
        <button type="button" onClick={props.onEdit} className="btn btn-sm">
          Edit
        </button>
        <button
          type="button"
          onClick={() => void core.call('tasks.delete', { id: task.id }).catch(props.onError)}
          className="btn btn-sm"
        >
          Delete
        </button>
      </div>
    </li>
  );
}

function TaskForm(props: {
  task: ScheduledTask | null;
  capabilities: Capability[];
  onDone: () => void;
  onError: (cause: unknown) => void;
}) {
  const { task } = props;
  const [name, setName] = useState(task?.name ?? '');
  const [prompt, setPrompt] = useState(task?.prompt ?? '');
  const [kind, setKind] = useState<TaskSchedule['kind']>(task?.schedule.kind ?? 'daily');
  const [weekday, setWeekday] = useState(task?.schedule.kind === 'weekly' ? task.schedule.weekday : 1);
  const [time, setTime] = useState(task?.schedule.time ?? '09:00');
  const [tier, setTier] = useState<Tier>(task?.tier ?? 'standard');
  const [allowed, setAllowed] = useState<Set<CapabilityId>>(new Set(task?.capabilities ?? []));
  const [saving, setSaving] = useState(false);

  const toggle = (id: CapabilityId): void => {
    const next = new Set(allowed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setAllowed(next);
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setSaving(true);
    const schedule: TaskSchedule = kind === 'daily' ? { kind, time } : { kind, weekday, time };
    core
      .call('tasks.save', {
        ...(task ? { id: task.id } : {}),
        name,
        prompt,
        schedule,
        capabilities: [...allowed],
        tier,
        enabled: task?.enabled ?? true,
      })
      .then(props.onDone)
      .catch(props.onError)
      .finally(() => setSaving(false));
  };

  const input = 'field';

  return (
    <form onSubmit={submit} className="sheet mt-3 px-5 py-4" data-tone="sky" data-testid="task-form">
      <p className="text-lg">{task ? `Edit "${task.name}"` : 'New scheduled task'}</p>
      <label className="mt-3 block">
        <span className="meta">Name</span>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={TASK_NAME_LIMIT}
          className={`selectable mt-0.5 block w-full ${input}`}
        />
      </label>
      <label className="mt-3 block">
        <span className="meta">What should the assistant do?</span>
        <textarea
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          required
          maxLength={TASK_PROMPT_LIMIT}
          rows={3}
          className={`selectable mt-0.5 block w-full resize-none ${input}`}
        />
      </label>

      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label>
          <span className="meta block">Repeats</span>
          <select value={kind} onChange={(event) => setKind(event.target.value as TaskSchedule['kind'])} className={input}>
            <option value="daily">Every day</option>
            <option value="weekly">Every week</option>
          </select>
        </label>
        {kind === 'weekly' && (
          <label>
            <span className="meta block">On</span>
            <select value={weekday} onChange={(event) => setWeekday(Number(event.target.value))} className={input}>
              {WEEKDAYS.map((day, index) => (
                <option key={day} value={index}>
                  {day}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          <span className="meta block">At</span>
          <input type="time" value={time} onChange={(event) => setTime(event.target.value)} required className={input} />
        </label>
        <label>
          <span className="meta block">Model level</span>
          <select value={tier} onChange={(event) => setTier(event.target.value as Tier)} className={input}>
            {TIERS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <fieldset className="mt-3">
        <legend className="meta">
          What this task may use. Anything it wants to change still waits for your approval.
        </legend>
        <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2">
          {props.capabilities.map((capability) => (
            <label key={capability.id} className="flex items-center gap-2.5">
              <input type="checkbox" checked={allowed.has(capability.id)} onChange={() => toggle(capability.id)} />
              <span>
                {capability.label}
                {capability.state === 'off' && <span className="text-muted"> (off in Permissions)</span>}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="mt-4 flex gap-3">
        <button type="submit" disabled={saving} className="btn btn-primary">
          Save
        </button>
        <button type="button" onClick={props.onDone} className="btn">
          Cancel
        </button>
      </div>
    </form>
  );
}
