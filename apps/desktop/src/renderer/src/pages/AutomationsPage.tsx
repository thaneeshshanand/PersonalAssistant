import { useState, type FormEvent } from 'react';
import type {
  BackgroundSettings,
  Capability,
  CapabilityId,
  PendingAction,
  ScheduledTask,
  TaskRun,
  TaskSchedule,
  Tier,
} from '@assistant/protocol';
import { SecondOpinionLine } from '../components/ApprovalCard';
import { Markdown } from '../components/Markdown';
import { TIERS } from '../components/RoutingSettings';
import { core } from '../lib/core';
import { errorMessage, formatWhen, riskLabel, riskTone, scheduleText } from '../lib/format';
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
    <div className="mx-auto max-w-2xl px-10 py-8">
      <h1 className="text-lg font-semibold">Automations</h1>
      <p className="mt-2 text-muted">
        Scheduled tasks run with nobody watching. They can read what you allow, but anything they want to change
        waits below for your approval.
      </p>
      {paused && (
        <p className="mt-3 rounded-md border border-warn/50 bg-warn/5 px-3 py-2 text-warn" role="status">
          The assistant is paused. Scheduled tasks do not run until you resume it. Reminders still notify you.
        </p>
      )}
      {error && (
        <p className="mt-3 text-bad" role="alert">
          {error}
        </p>
      )}

      <section className="mt-6" aria-label="Waiting for your approval">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted">
          Waiting for your approval ({inbox.items.length})
        </h2>
        {inbox.items.length === 0 ? (
          <p className="mt-2 text-muted">Nothing is waiting.</p>
        ) : (
          inbox.items.map((action) => <InboxCard key={action.id} action={action} />)
        )}
      </section>

      <section className="mt-8" aria-label="Scheduled tasks">
        <div className="flex items-baseline justify-between">
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted">Scheduled tasks</h2>
          {editing === null && (
            <button
              type="button"
              onClick={() => setEditing('new')}
              className="rounded-md border border-line px-2.5 py-1 hover:bg-line/50"
            >
              New task
            </button>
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

        <ul className="mt-2 space-y-3" data-testid="task-list">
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
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted">Notices</h2>
        <label className="mt-2 flex items-center gap-3 rounded-lg border border-line px-4 py-3">
          <input
            type="checkbox"
            checked={notices}
            onChange={(event) =>
              void core
                .call('background.set', { birthdayNotices: event.target.checked })
                .then(settings.reload)
                .catch(fail)
            }
            className="h-4 w-4 accent-accent"
          />
          <span>
            Birthday notices
            <span className="block text-[11px] text-muted">A week before and on the day, after 8 in the morning.</span>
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
    <div className="mt-2 rounded-lg border border-warn/50 bg-warn/5 p-4" data-testid="inbox-card">
      <div className="flex items-baseline justify-between gap-4">
        <p className="text-[11px] text-muted">
          From "{action.taskName}" · {formatWhen(action.createdAt)}
        </p>
        <span className={`text-xs font-medium ${riskTone(action.risk)}`}>{riskLabel(action.risk)}</span>
      </div>
      <p className="selectable mt-1.5 font-medium">{action.title}</p>
      {action.fields.length > 0 && (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          {action.fields.map((field) => (
            <div key={field.label} className="contents">
              <dt className="text-muted">{field.label}</dt>
              <dd className="selectable min-w-0 break-words">{field.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {action.reasons.length > 0 && (
        <p className="mt-2 text-muted">
          <span className="font-medium text-ink">Why it is waiting: </span>
          {action.reasons.join(' ')}
        </p>
      )}
      {action.secondOpinion && <SecondOpinionLine opinion={action.secondOpinion} />}
      {problem && (
        <p className="mt-2 text-bad" role="alert">
          Not done: {problem} It is still here, so you can try again or decline it.
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => answer('approve')}
          className="rounded-md bg-accent px-3 py-1.5 font-medium text-white disabled:opacity-50"
        >
          Approve
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => answer('deny')}
          className="rounded-md border border-line px-3 py-1.5 font-medium hover:bg-line/50 disabled:opacity-50"
        >
          Decline
        </button>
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
    <li className="rounded-lg border border-line p-4" data-testid="task-card" data-task={task.name}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium">{task.name}</p>
          <p className="mt-0.5 text-[11px] text-muted">
            {scheduleText(task.schedule)} · {task.tier} level
            {task.enabled && task.nextRunAt ? ` · next ${formatWhen(task.nextRunAt)}` : ' · switched off'}
          </p>
        </div>
        <label className="flex shrink-0 items-center gap-1.5 text-[12px] text-muted">
          <input
            type="checkbox"
            checked={task.enabled}
            onChange={(event) => toggle(event.target.checked)}
            aria-label={`${task.name}: enabled`}
            className="h-4 w-4 accent-accent"
          />
          On
        </label>
      </div>

      <p className="selectable mt-2 text-muted">{task.prompt}</p>
      <p className="mt-2 text-[11px] text-muted">
        May use: {task.capabilities.length === 0 ? 'nothing' : task.capabilities.map(labelOf).join(', ')}
      </p>

      {run && (
        <div className="mt-3 rounded-md bg-line/30 px-3 py-2" data-testid="task-run" data-status={run.status}>
          <p className="text-[11px] text-muted">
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
          className="rounded-md border border-line px-2.5 py-1 hover:bg-line/50 disabled:opacity-50"
        >
          Run now
        </button>
        <button type="button" onClick={props.onEdit} className="rounded-md border border-line px-2.5 py-1 hover:bg-line/50">
          Edit
        </button>
        {task.kind === 'custom' && (
          <button
            type="button"
            onClick={() => void core.call('tasks.delete', { id: task.id }).catch(props.onError)}
            className="rounded-md border border-line px-2.5 py-1 hover:bg-line/50"
          >
            Delete
          </button>
        )}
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

  const input = 'rounded-md border border-line bg-canvas px-2 py-1 outline-none focus:border-accent';

  return (
    <form onSubmit={submit} className="mt-2 rounded-lg border border-accent/40 p-4" data-testid="task-form">
      <p className="font-medium">{task ? `Edit "${task.name}"` : 'New scheduled task'}</p>
      <label className="mt-3 block">
        <span className="text-[11px] text-muted">Name</span>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={80}
          className={`selectable mt-0.5 block w-full ${input}`}
        />
      </label>
      <label className="mt-3 block">
        <span className="text-[11px] text-muted">What should the assistant do?</span>
        <textarea
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          required
          maxLength={2000}
          rows={3}
          className={`selectable mt-0.5 block w-full resize-none ${input}`}
        />
      </label>

      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label>
          <span className="block text-[11px] text-muted">Repeats</span>
          <select value={kind} onChange={(event) => setKind(event.target.value as TaskSchedule['kind'])} className={input}>
            <option value="daily">Every day</option>
            <option value="weekly">Every week</option>
          </select>
        </label>
        {kind === 'weekly' && (
          <label>
            <span className="block text-[11px] text-muted">On</span>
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
          <span className="block text-[11px] text-muted">At</span>
          <input type="time" value={time} onChange={(event) => setTime(event.target.value)} required className={input} />
        </label>
        <label>
          <span className="block text-[11px] text-muted">Model level</span>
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
        <legend className="text-[11px] text-muted">
          What this task may use. Anything it wants to change still waits for your approval.
        </legend>
        <div className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1">
          {props.capabilities.map((capability) => (
            <label key={capability.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={allowed.has(capability.id)}
                onChange={() => toggle(capability.id)}
                className="h-4 w-4 accent-accent"
              />
              <span>
                {capability.label}
                {capability.state === 'off' && <span className="text-muted"> (off in Permissions)</span>}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="mt-4 flex gap-2">
        <button type="submit" disabled={saving} className="rounded-md bg-accent px-3 py-1.5 font-medium text-white disabled:opacity-50">
          Save
        </button>
        <button type="button" onClick={props.onDone} className="rounded-md border border-line px-3 py-1.5 font-medium hover:bg-line/50">
          Cancel
        </button>
      </div>
    </form>
  );
}
