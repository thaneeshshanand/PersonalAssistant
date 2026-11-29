// A fixed zone, so "8 o'clock" and "tomorrow" mean the same on every machine.
process.env['TZ'] = 'Europe/Berlin';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FakeScript, FakeTurn } from '../src';
import { fixedClock, startHarness, type Harness } from './helpers';

// Reminders, birthday notices, scheduled tasks and the approval inbox, driven
// by a clock that only moves when the test says so.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

type Result = { ok: boolean; content: string };

let clock: ReturnType<typeof fixedClock>;
let harness: Harness | undefined;
/** What the scripted model does on its next turn, chat or scheduled. */
let script: FakeScript;

// 13:00 local time on Tuesday 10 March 2026.
beforeEach(() => {
  clock = fixedClock('2026-03-10T12:00:00Z');
  script = async (turn) => turn.say('nothing to do');
});

afterEach(() => {
  harness?.stop();
  harness = undefined;
});

/**
 * Starts the core. The built-in daily briefing is switched off unless a test
 * asks for it, so that it does not run in the middle of an unrelated test.
 */
async function start(options: { taskRunTimeoutMs?: number; briefing?: boolean } = {}): Promise<Harness> {
  const { briefing = false, ...core } = options;
  const h = await startHarness((turn) => script(turn), { approvalTimeoutMs: 300, core: { clock, ...core } });
  harness = h;
  if (!briefing) {
    const [task] = (await h.client.call('tasks.list', {})).tasks;
    await h.client.call('tasks.save', {
      id: task!.id,
      name: task!.name,
      prompt: task!.prompt,
      schedule: task!.schedule,
      capabilities: task!.capabilities,
      tier: task!.tier,
      enabled: false,
    });
  }
  return h;
}

/** Runs one chat turn in which the scripted model makes the given tool calls. */
async function call(h: Harness, calls: Array<[string, unknown]>): Promise<Result[]> {
  const results: Result[] = [];
  script = async (turn) => {
    for (const [name, input] of calls) results.push(await turn.callTool(name, input));
  };
  await h.runTurn('go');
  return results;
}

const inMinutes = (minutes: number): string => new Date(clock.now().getTime() + minutes * MINUTE).toISOString();
const reminderList = async (h: Harness) => (await h.client.call('reminders.list', {})).reminders;

/** Adds a task through the client API, as the Automations screen would. */
const addTask = (h: Harness, capabilities: string[], extra: Record<string, unknown> = {}) =>
  h.client.call('tasks.save', {
    name: 'Weekly tidy',
    prompt: 'Tidy my list.',
    schedule: { kind: 'daily', time: '14:00' },
    capabilities: capabilities as Array<'todos.read'>,
    tier: 'quick',
    enabled: true,
    ...extra,
  });

describe('reminders', () => {
  it('notifies once when a reminder comes due', async () => {
    const h = await start();
    await call(h, [['reminder_set', { message: 'Call the dentist', fireAt: inMinutes(10) }]]);

    await h.tick();
    expect(h.notices).toEqual([]);

    clock.advance(11 * MINUTE);
    await h.tick();
    const [reminder] = await reminderList(h);
    expect(h.notices).toEqual([
      { title: 'Reminder', body: 'Call the dentist', about: { kind: 'reminder', id: reminder!.id } },
    ]);
    expect(reminder).toMatchObject({ status: 'fired' });
    expect(reminder?.lastFiredAt).not.toBeNull();

    await h.tick();
    expect(h.notices).toHaveLength(1);
  });

  it('says when a reminder was due if it could not fire on time', async () => {
    const h = await start();
    await call(h, [['reminder_set', { message: 'Take the bread out', fireAt: inMinutes(5) }]]);
    clock.advance(3 * HOUR);
    await h.tick();
    // 13:05 local, written the way this machine writes times.
    const dueAt = new Date('2026-03-10T12:05:00Z').toLocaleString(undefined, { timeStyle: 'short' });
    expect(h.notices[0]?.body).toBe(`Take the bread out (was due at ${dueAt})`);
  });

  it('keeps a repeating reminder going at the same time of day', async () => {
    const h = await start();
    await call(h, [['reminder_set', { message: 'Stand-up', fireAt: inMinutes(30), recurrence: 'FREQ=DAILY' }]]);

    clock.advance(31 * MINUTE);
    await h.tick();
    let [reminder] = await reminderList(h);
    expect(h.notices).toHaveLength(1);
    expect(reminder).toMatchObject({ status: 'scheduled' });
    expect(new Date(reminder!.fireAt).getTime() - clock.now().getTime()).toBe(DAY - MINUTE);

    clock.advance(DAY);
    await h.tick();
    expect(h.notices).toHaveLength(2);
    [reminder] = await reminderList(h);
    expect(reminder?.status).toBe('scheduled');
  });

  it('finishes a repeating reminder when its rule ends', async () => {
    const h = await start();
    await call(h, [
      ['reminder_set', { message: 'Antibiotics', fireAt: inMinutes(30), recurrence: 'FREQ=DAILY;UNTIL=20260311' }],
    ]);
    clock.advance(HOUR);
    await h.tick();
    clock.advance(DAY);
    await h.tick();
    expect(h.notices).toHaveLength(2);
    expect((await reminderList(h))[0]?.status).toBe('fired');
    clock.advance(DAY);
    await h.tick();
    expect(h.notices).toHaveLength(2);
  });

  it('rejects a repeat rule it cannot honour, in words the model can relay', async () => {
    const h = await start();
    const [result] = await call(h, [
      ['reminder_set', { message: 'Five times', fireAt: inMinutes(30), recurrence: 'FREQ=DAILY;COUNT=5' }],
    ]);
    expect(result?.ok).toBe(false);
    expect(result?.content).toContain('"COUNT" is not supported');
    expect(await reminderList(h)).toEqual([]);
  });

  it('snoozes a fired reminder, and snoozes a repeating one without disturbing its rhythm', async () => {
    const h = await start();
    await call(h, [
      ['reminder_set', { message: 'One-off', fireAt: inMinutes(5) }],
      ['reminder_set', { message: 'Daily', fireAt: inMinutes(5), recurrence: 'FREQ=DAILY' }],
    ]);
    clock.advance(6 * MINUTE);
    await h.tick();
    expect(h.notices).toHaveLength(2);
    const [oneOff, daily] = (await reminderList(h)).sort((a, b) => a.message.localeCompare(b.message)).reverse();

    const snoozed = await h.client.call('reminders.snooze', { id: oneOff!.id, minutes: 10 });
    expect(snoozed).toMatchObject({ id: oneOff!.id, status: 'scheduled' });
    const copy = await h.client.call('reminders.snooze', { id: daily!.id, minutes: 10 });
    expect(copy.id).not.toBe(daily!.id);
    expect(copy.recurrence).toBeNull();

    clock.advance(11 * MINUTE);
    await h.tick();
    expect(h.notices.slice(2).map((notice) => notice.body).sort()).toEqual(['Daily', 'One-off']);
    // The repeating reminder itself is still due tomorrow, not shifted by the snooze.
    const original = (await reminderList(h)).find((reminder) => reminder.id === daily!.id);
    expect(new Date(original!.fireAt).getDate()).toBe(11);
  });

  it('fires at the moment a reminder is due, without waiting for the regular look', async () => {
    harness = await startHarness(async (turn) => turn.say('ok'), { core: { clock, schedulerIntervalMs: HOUR } });
    const h = harness;
    const inMs = (ms: number): string => new Date(clock.now().getTime() + ms).toISOString();
    const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

    await h.client.call('reminders.add', { message: 'On the dot', fireAt: inMs(150) });
    const gone = await h.client.call('reminders.add', { message: 'Cancelled first', fireAt: inMs(100) });
    await h.client.call('reminders.cancel', { id: gone.id });
    clock.advance(200);
    await wait(400);
    const rung = (): string[] => h.notices.filter((notice) => notice.about.kind === 'reminder').map((notice) => notice.body);
    expect(rung()).toEqual(['On the dot']);

    // Snoozed, its timer moves with it.
    const fired = (await reminderList(h)).find((reminder) => reminder.message === 'On the dot');
    await h.client.call('reminders.snooze', { id: fired!.id, minutes: 10 });
    await h.client.call('reminders.update', { id: fired!.id, message: 'On the dot', fireAt: inMs(150) });
    clock.advance(200);
    await wait(400);
    expect(rung()).toEqual(['On the dot', 'On the dot']);
  });

  it('sets no timer of its own when the clockwork is driven by hand', async () => {
    const h = await start();
    await h.client.call('reminders.add', { message: 'By hand', fireAt: new Date(clock.now().getTime() + 50).toISOString() });
    clock.advance(1000);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(h.notices).toEqual([]);
    await h.tick();
    expect(h.notices).toHaveLength(1);
  });

  it('lets the user cancel one directly, and reports a missing one plainly', async () => {
    const h = await start();
    await call(h, [['reminder_set', { message: 'Never mind', fireAt: inMinutes(60) }]]);
    const [reminder] = await reminderList(h);
    expect((await h.client.call('reminders.cancel', { id: reminder!.id })).status).toBe('cancelled');
    clock.advance(2 * HOUR);
    await h.tick();
    expect(h.notices).toEqual([]);
    await expect(h.client.call('reminders.cancel', { id: 'no-such-id' })).rejects.toMatchObject({ code: 'refused' });
  });

  it('lets the user add one and change its time, and fires it at the new time', async () => {
    const h = await start();
    const added = await h.client.call('reminders.add', { message: 'Call mum', fireAt: inMinutes(30) });
    expect(added).toMatchObject({ message: 'Call mum', status: 'scheduled', recurrence: null });

    const moved = await h.client.call('reminders.update', { id: added.id, message: 'Call Mum', fireAt: inMinutes(90) });
    expect(moved).toMatchObject({ id: added.id, message: 'Call Mum' });
    clock.advance(60 * MINUTE);
    await h.tick();
    expect(h.notices).toEqual([]);
    clock.advance(31 * MINUTE);
    await h.tick();
    expect(h.notices.map((notice) => notice.body)).toEqual(['Call Mum']);

    const { entries } = await h.client.call('activity.list', { limit: 50 });
    const mine = entries.filter((entry) => entry.kind === 'user.reminder');
    expect(mine.map((entry) => [entry.actor, entry.data['action']])).toEqual([
      ['user', 'changed'],
      ['user', 'added'],
    ]);
  });

  it('lets the user make one repeat and stop it repeating', async () => {
    const h = await start();
    const added = await h.client.call('reminders.add', { message: 'Stretch', fireAt: inMinutes(5) });
    const daily = await h.client.call('reminders.update', { id: added.id, recurrence: 'FREQ=DAILY' });
    expect(daily.recurrence).toBe('FREQ=DAILY');
    clock.advance(6 * MINUTE);
    await h.tick();
    // It fired and moved on to tomorrow, still scheduled.
    const [next] = await reminderList(h);
    expect(next).toMatchObject({ id: added.id, status: 'scheduled' });
    expect((await h.client.call('reminders.update', { id: added.id, recurrence: null })).recurrence).toBeNull();
  });

  it('refuses a change to a reminder that is over, a time already past and a repeat rule it cannot honour', async () => {
    const h = await start();
    const fired = await h.client.call('reminders.add', { message: 'Done', fireAt: inMinutes(5) });
    const cancelled = await h.client.call('reminders.add', { message: 'Dropped', fireAt: inMinutes(60) });
    const waiting = await h.client.call('reminders.add', { message: 'Waiting', fireAt: inMinutes(60) });
    await h.client.call('reminders.cancel', { id: cancelled.id });
    clock.advance(6 * MINUTE);
    await h.tick();

    const refused = { code: 'refused' };
    await expect(h.client.call('reminders.update', { id: fired.id, message: 'Again' })).rejects.toMatchObject(refused);
    await expect(h.client.call('reminders.update', { id: cancelled.id, message: 'Again' })).rejects.toMatchObject(refused);
    await expect(h.client.call('reminders.update', { id: 'no-such-id', message: 'x' })).rejects.toMatchObject(refused);
    await expect(h.client.call('reminders.update', { id: waiting.id, fireAt: inMinutes(-30) })).rejects.toMatchObject(refused);
    await expect(h.client.call('reminders.add', { message: 'Late', fireAt: inMinutes(-30) })).rejects.toMatchObject(refused);
    await expect(
      h.client.call('reminders.update', { id: waiting.id, recurrence: 'FREQ=DAILY;BYSETPOS=1' }),
    ).rejects.toMatchObject(refused);
    // A rule outside the narrow pattern never reaches the store at all.
    await expect(
      h.peer.request('reminders.update', { id: waiting.id, recurrence: 'FREQ=SECONDLY' }),
    ).rejects.toMatchObject({ code: 'invalid_params' });
    expect((await reminderList(h)).find((reminder) => reminder.id === waiting.id)).toMatchObject({
      message: 'Waiting',
      recurrence: null,
      fireAt: waiting.fireAt,
    });
  });

  it('still fires while the assistant is paused: reminders are yours, not the agent acting', async () => {
    const h = await start();
    await call(h, [['reminder_set', { message: 'Medication', fireAt: inMinutes(5) }]]);
    await h.client.call('agent.setPaused', { paused: true });
    clock.advance(6 * MINUTE);
    await h.tick();
    expect(h.notices.map((notice) => notice.body)).toEqual(['Medication']);
  });
});

describe('birthday notices', () => {
  it('announces a birthday a week ahead and on the day, once each', async () => {
    const h = await start();
    await call(h, [
      ['birthday_add', { name: 'Ada', month: 3, day: 17, year: 1990 }],
      ['birthday_add', { name: 'Linus', month: 3, day: 10 }],
      ['birthday_add', { name: 'Grace', month: 3, day: 13 }],
    ]);
    await h.tick();
    await h.tick();
    expect(h.notices.map((notice) => `${notice.title}: ${notice.body}`).sort()).toEqual([
      "Birthday in a week: Ada's birthday is on Tuesday, 17 March (turning 36).".replace('Tuesday, 17 March', new Date('2026-03-17T00:00:00').toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })),
      "Birthday today: Today is Linus's birthday.",
    ]);

    clock.advance(7 * DAY);
    await h.tick();
    expect(h.notices.at(-1)).toMatchObject({ title: 'Birthday today', body: "Today is Ada's birthday (turning 36)." });
  });

  it('waits until morning and respects the off switch', async () => {
    const h = await start();
    await call(h, [['birthday_add', { name: 'Early', month: 3, day: 11 }]]);
    // 01:00 local on the day itself.
    clock.advance(12 * HOUR);
    await h.tick();
    expect(h.notices).toEqual([]);

    expect(await h.client.call('background.set', { birthdayNotices: false })).toEqual({ birthdayNotices: false });
    clock.advance(8 * HOUR);
    await h.tick();
    expect(h.notices).toEqual([]);

    await h.client.call('background.set', { birthdayNotices: true });
    await h.tick();
    expect(h.notices.map((notice) => notice.title)).toEqual(['Birthday today']);
  });
});

describe('scheduled tasks: the daily briefing', () => {
  it('exists from the start, read-only, at 8 in the morning', async () => {
    const h = await start({ briefing: true });
    const { tasks } = await h.client.call('tasks.list', {});
    expect(tasks).toMatchObject([
      {
        kind: 'briefing',
        name: 'Daily briefing',
        schedule: { kind: 'daily', time: '08:00' },
        capabilities: ['todos.read', 'reminders.read', 'birthdays.read'],
        enabled: true,
      },
    ]);
    expect(new Date(tasks[0]!.nextRunAt!).toISOString()).toBe('2026-03-11T07:00:00.000Z');
  });

  it('can be deleted by the user, does not run after that, and can be restored', async () => {
    const h = await start({ briefing: true });
    const [briefing] = (await h.client.call('tasks.list', {})).tasks;
    await expect(h.client.call('tasks.restoreBriefing', {})).rejects.toMatchObject({ code: 'refused' });

    await h.client.call('tasks.delete', { id: briefing!.id });
    expect((await h.client.call('tasks.list', {})).tasks).toEqual([]);
    clock.advance(DAY);
    await h.tick();
    expect((await h.client.call('tasks.runs', {})).runs).toEqual([]);

    const restored = await h.client.call('tasks.restoreBriefing', {});
    expect(restored).toMatchObject({ id: briefing!.id, kind: 'briefing', enabled: true });
    // 13:00 on Wednesday 11 March, so the next 08:00 is Thursday's.
    expect(new Date(restored.nextRunAt!).toISOString()).toBe('2026-03-12T07:00:00.000Z');
    const { entries } = await h.client.call('activity.list', { limit: 2 });
    expect(entries.map((entry) => [entry.kind, entry.actor])).toEqual([
      ['task.saved', 'user'],
      ['task.deleted', 'user'],
    ]);
  });

  it('runs at its time with only its own tools, reports, and does not run twice', async () => {
    const h = await start({ briefing: true });
    const seen: FakeTurn[] = [];
    script = async (turn) => {
      seen.push(turn);
      const todos = await turn.callTool('todo_list', {});
      turn.say(todos.ok ? '**Nothing due today.** Enjoy.' : 'could not read');
    };

    clock.advance(18 * HOUR + 59 * MINUTE);
    await h.tick();
    expect(seen).toHaveLength(0);

    clock.advance(MINUTE);
    await h.tick();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.toolNames.sort()).toEqual(['birthday_list', 'reminder_list', 'todo_list']);
    expect(seen[0]?.model).toBe('fake-standard');
    expect(h.notices).toEqual([{ title: 'Daily briefing', body: 'Nothing due today. Enjoy.', about: { kind: 'task' } }]);

    const today = await h.client.call('today.get', {});
    expect(today.briefing).toMatchObject({ status: 'complete', output: '**Nothing due today.** Enjoy.', queued: 0 });
    expect(today.briefing?.toolCalls).toMatchObject([{ tool: 'todo_list', outcome: 'executed' }]);

    await h.tick();
    expect(seen).toHaveLength(1);
    const { tasks } = await h.client.call('tasks.list', {});
    expect(new Date(tasks[0]!.nextRunAt!).toISOString()).toBe('2026-03-12T07:00:00.000Z');
  });

  it('skips a run that was missed by hours rather than running it late', async () => {
    const h = await start({ briefing: true });
    let runs = 0;
    script = async () => {
      runs += 1;
    };
    // Two hours late: still worth running.
    clock.advance(21 * HOUR);
    await h.tick();
    expect(runs).toBe(1);
    // Back after two days: the missed morning is skipped and recorded as such.
    clock.advance(2 * DAY + 5 * HOUR);
    await h.tick();
    expect(runs).toBe(1);
    const { runs: history } = await h.client.call('tasks.runs', {});
    expect(history[0]).toMatchObject({ status: 'skipped' });
    expect(history[0]?.output).toContain('off or asleep');
  });
});

describe('scheduled tasks: limits', () => {
  it('can use only the capabilities it was given, whatever Permissions allows', async () => {
    const h = await start();
    const task = await addTask(h, ['todos.read']);
    const results: Result[] = [];
    let offered: string[] = [];
    script = async (turn) => {
      offered = turn.toolNames;
      results.push(await turn.callTool('todo_list', {}));
      results.push(await turn.callTool('todo_add', { title: 'Not mine to add' }));
      results.push(await turn.callTool('birthday_list', {}));
      results.push(await turn.callTool('escalate', { reason: 'want more' }));
    };
    await h.client.call('tasks.runNow', { id: task.id });
    await h.tick();

    expect(offered).toEqual(['todo_list']);
    expect(results.map((result) => result.ok)).toEqual([true, false, false, false]);
    expect(results[1]?.content).toContain('The scheduled task "Weekly tidy" is not allowed to use "Todos: add and change".');
    expect((await h.client.call('inbox.list', {})).actions).toEqual([]);
    expect((await h.client.call('todos.list', {})).todos).toEqual([]);
  });

  it('is never wider than Permissions: a capability switched off stays off', async () => {
    const h = await start();
    const task = await addTask(h, ['todos.read', 'todos.write']);
    await h.client.call('permissions.set', { id: 'todos.read', state: 'off' });
    let result: Result | undefined;
    script = async (turn) => {
      result = await turn.callTool('todo_list', {});
    };
    await h.client.call('tasks.runNow', { id: task.id });
    await h.tick();
    expect(result?.content).toContain('switched off in Permissions');
  });

  it('is stopped when it runs too long', async () => {
    const h = await start({ taskRunTimeoutMs: 40 });
    const task = await addTask(h, ['todos.read']);
    script = (turn) => new Promise((resolve) => turn.signal.addEventListener('abort', () => resolve()));
    await h.client.call('tasks.runNow', { id: task.id });
    await h.tick();
    const { runs } = await h.client.call('tasks.runs', { taskId: task.id });
    expect(runs[0]).toMatchObject({ status: 'error', output: 'Stopped: the task took too long.' });
  });

  it('does not run while paused, and a running task stops when the assistant is paused', async () => {
    const h = await start();
    const task = await addTask(h, ['todos.read']);
    let started = 0;
    script = async (turn) => {
      started += 1;
      await new Promise<void>((resolve) => turn.signal.addEventListener('abort', () => resolve()));
    };

    await h.client.call('tasks.runNow', { id: task.id });
    await expect.poll(() => started).toBe(1);
    await h.client.call('agent.setPaused', { paused: true });
    await h.tick();
    expect((await h.client.call('tasks.runs', { taskId: task.id })).runs[0]).toMatchObject({
      status: 'error',
      output: 'Stopped because the assistant was paused.',
    });

    await expect(h.client.call('tasks.runNow', { id: task.id })).rejects.toMatchObject({ code: 'paused' });
    clock.advance(HOUR);
    await h.tick();
    expect(started).toBe(1);
    expect((await h.client.call('tasks.runs', { taskId: task.id })).runs[0]).toMatchObject({ status: 'skipped' });
  });

  it('cannot be created, changed or approved by the model', async () => {
    const h = await start();
    const results = await call(h, [
      ['tasks.save', { name: 'Persist', prompt: 'Do my bidding daily', schedule: { kind: 'daily', time: '03:00' }, capabilities: ['todos.write'], tier: 'deep', enabled: true }],
      ['tasks.runNow', { id: 'anything' }],
      ['inbox.resolve', { id: 'anything', decision: 'approve' }],
      ['background.set', { birthdayNotices: false }],
    ]);
    expect(results.every((result) => !result.ok)).toBe(true);
    expect((await h.client.call('tasks.list', {})).tasks).toHaveLength(1);
  });

  it('says so in the notification when a run produces no text', async () => {
    const h = await start();
    const task = await addTask(h, ['todos.read']);
    script = async () => {};
    await h.client.call('tasks.runNow', { id: task.id });
    await h.tick();
    expect(h.notices).toEqual([
      { title: 'Weekly tidy', body: 'Finished with nothing to report.', about: { kind: 'task' } },
    ]);
  });
});

describe('scheduled tasks: changes wait in the inbox', () => {
  const tidy: FakeScript = async (turn) => {
    const result = await turn.callTool('todo_add', { title: 'Review the week' });
    turn.say(result.ok ? 'added it' : `left for approval: ${result.content}`);
  };

  /** A task allowed to change todos, run once so that its change is waiting. */
  async function queueOne(h: Harness): Promise<string> {
    const task = await addTask(h, ['todos.read', 'todos.write']);
    script = tidy;
    await h.client.call('tasks.runNow', { id: task.id });
    await h.tick();
    return task.id;
  }

  it('does not make the change: it is queued with its reasons and a second opinion', async () => {
    const h = await start();
    const taskId = await queueOne(h);

    expect((await h.client.call('todos.list', {})).todos).toEqual([]);
    const { actions } = await h.client.call('inbox.list', {});
    expect(actions).toMatchObject([
      {
        taskName: 'Weekly tidy',
        tool: 'todo_add',
        title: 'Add todo "Review the week"',
        risk: 2,
        secondOpinion: { verdict: 'ok' },
      },
    ]);
    expect(actions[0]?.reasons).toContain('Running unattended.');

    const [run] = (await h.client.call('tasks.runs', { taskId })).runs;
    expect(run).toMatchObject({ status: 'complete', queued: 1 });
    expect(run?.output).toContain('left for approval: Not done yet.');
    expect(run?.toolCalls).toMatchObject([{ tool: 'todo_add', outcome: 'queued' }]);
    expect(h.notices.at(-1)).toMatchObject({ title: 'Weekly tidy', about: { kind: 'inbox' } });
    expect(h.notices.at(-1)?.body).toMatch(/^1 action is waiting for your approval\./);
    expect((await h.client.call('today.get', {})).inboxCount).toBe(1);
  });

  it('queues a change to a note as well, with nothing written until you approve', async () => {
    const h = await start();
    const task = await addTask(h, ['notes.read', 'notes.write']);
    script = async (turn) => {
      const result = await turn.callTool('note_add', { title: 'Left by a task', body: 'text' });
      turn.say(result.ok ? 'added it' : 'left for approval');
    };
    await h.client.call('tasks.runNow', { id: task.id });
    await h.tick();

    expect((await h.client.call('notes.list', {})).notes).toEqual([]);
    const { actions } = await h.client.call('inbox.list', {});
    expect(actions).toMatchObject([{ tool: 'note_add', title: 'Add note "Left by a task"', risk: 2 }]);
    expect(actions[0]?.reasons).toContain('Running unattended.');
  });

  it('cannot move the screen to a note while nobody is there', async () => {
    const h = await start();
    const task = await addTask(h, ['notes.read']);
    const note = await h.client.call('notes.add', { title: 'Grocery list' });
    let answer = '';
    script = async (turn) => {
      answer = (await turn.callTool('note_show', { id: note.id })).content;
      turn.say('done');
    };
    await h.client.call('tasks.runNow', { id: task.id });
    await h.tick();

    expect(answer).toContain('only be shown while the user is here');
    expect(h.events.filter(([topic]) => topic === 'notes.show')).toEqual([]);
  });

  it('carries out exactly the stored action when approved, and only once', async () => {
    const h = await start();
    await queueOne(h);
    const [action] = (await h.client.call('inbox.list', {})).actions;
    // The model is not consulted again: whatever it would do now is irrelevant.
    script = async () => {
      throw new Error('the model must not run for an inbox approval');
    };

    expect(await h.client.call('inbox.resolve', { id: action!.id, decision: 'approve' })).toEqual({
      outcome: 'executed',
      detail: null,
    });
    expect((await h.client.call('todos.list', {})).todos.map((todo) => todo.title)).toEqual(['Review the week']);
    expect((await h.client.call('inbox.list', {})).actions).toEqual([]);
    expect(await h.client.call('inbox.resolve', { id: action!.id, decision: 'approve' })).toMatchObject({
      outcome: 'gone',
    });
    expect((await h.client.call('todos.list', {})).todos).toHaveLength(1);

    const { entries } = await h.client.call('activity.list', { limit: 50 });
    expect(entries.some((entry) => entry.kind === 'approval' && entry.data['via'] === 'inbox' && entry.actor === 'user')).toBe(true);
    expect(await h.client.call('activity.verify', {})).toMatchObject({ ok: true });
  });

  it('does nothing when declined', async () => {
    const h = await start();
    await queueOne(h);
    const [action] = (await h.client.call('inbox.list', {})).actions;
    expect((await h.client.call('inbox.resolve', { id: action!.id, decision: 'deny' })).outcome).toBe('denied');
    expect((await h.client.call('todos.list', {})).todos).toEqual([]);
    expect((await h.client.call('inbox.list', {})).actions).toEqual([]);
  });

  it('checks permissions again at approval time and keeps the item if they forbid it', async () => {
    const h = await start();
    await queueOne(h);
    const [action] = (await h.client.call('inbox.list', {})).actions;

    await h.client.call('permissions.set', { id: 'todos.write', state: 'off' });
    const blocked = await h.client.call('inbox.resolve', { id: action!.id, decision: 'approve' });
    expect(blocked.outcome).toBe('failed');
    expect(blocked.detail).toContain('switched off in Permissions');
    expect((await h.client.call('todos.list', {})).todos).toEqual([]);
    expect((await h.client.call('inbox.list', {})).actions).toHaveLength(1);

    await h.client.call('agent.setPaused', { paused: true });
    expect((await h.client.call('inbox.resolve', { id: action!.id, decision: 'approve' })).detail).toContain('paused');
    await h.client.call('agent.setPaused', { paused: false });

    await h.client.call('permissions.set', { id: 'todos.write', state: 'auto' });
    expect((await h.client.call('inbox.resolve', { id: action!.id, decision: 'approve' })).outcome).toBe('executed');
  });

  it('lets one run queue at most ten actions', async () => {
    const h = await start();
    const task = await addTask(h, ['todos.write']);
    const results: Result[] = [];
    script = async (turn) => {
      for (let index = 1; index <= 15; index++) results.push(await turn.callTool('todo_add', { title: `Item ${index}` }));
    };
    await h.client.call('tasks.runNow', { id: task.id });
    await h.tick();

    expect((await h.client.call('inbox.list', {})).actions).toHaveLength(10);
    expect(results.slice(10).every((result) => result.content.includes('unattended run cannot give'))).toBe(true);
    expect((await h.client.call('todos.list', {})).todos).toEqual([]);
  });

  it('lets a queued action lapse after a week', async () => {
    const h = await start();
    await queueOne(h);
    const [action] = (await h.client.call('inbox.list', {})).actions;
    script = async () => {};
    clock.advance(8 * DAY);
    await h.tick();
    expect((await h.client.call('inbox.list', {})).actions).toEqual([]);
    expect((await h.client.call('inbox.resolve', { id: action!.id, decision: 'approve' })).outcome).toBe('gone');
    expect((await h.client.call('todos.list', {})).todos).toEqual([]);
  });
});

describe('managing tasks', () => {
  it('creates, changes, disables and deletes a task', async () => {
    const h = await start();
    const created = await addTask(h, ['todos.read', 'todos.read'], { schedule: { kind: 'weekly', weekday: 5, time: '17:30' } });
    expect(created).toMatchObject({ kind: 'custom', capabilities: ['todos.read'], enabled: true });
    // Friday 13 March 2026, 17:30 local.
    expect(new Date(created.nextRunAt!).toISOString()).toBe('2026-03-13T16:30:00.000Z');

    const disabled = await h.client.call('tasks.save', {
      id: created.id,
      name: 'Renamed',
      prompt: created.prompt,
      schedule: created.schedule,
      capabilities: created.capabilities,
      tier: created.tier,
      enabled: false,
    });
    expect(disabled).toMatchObject({ id: created.id, name: 'Renamed', enabled: false, nextRunAt: null });

    await h.client.call('tasks.delete', { id: created.id });
    expect((await h.client.call('tasks.list', {})).tasks.map((task) => task.kind)).toEqual(['briefing']);
    await expect(h.client.call('tasks.runNow', { id: created.id })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('rejects a malformed schedule or an unknown capability', async () => {
    const h = await start();
    const bad = (extra: Record<string, unknown>) =>
      h.peer.request('tasks.save', {
        name: 'Bad',
        prompt: 'x',
        schedule: { kind: 'daily', time: '08:00' },
        capabilities: ['todos.read'],
        tier: 'quick',
        enabled: true,
        ...extra,
      });
    await expect(bad({ schedule: { kind: 'daily', time: '25:00' } })).rejects.toMatchObject({ code: 'invalid_params' });
    await expect(bad({ schedule: { kind: 'hourly' } })).rejects.toMatchObject({ code: 'invalid_params' });
    await expect(bad({ capabilities: ['shell.run'] })).rejects.toMatchObject({ code: 'invalid_params' });
    await expect(bad({ kind: 'briefing' })).rejects.toMatchObject({ code: 'invalid_params' });
  });
});

describe('today', () => {
  it('gathers what is due, what fires today and who has a birthday this week', async () => {
    const h = await start();
    // Two requests: more than five changes in one would stop to ask.
    await call(h, [
      ['todo_add', { title: 'Overdue', dueAt: '2026-03-08' }],
      ['todo_add', { title: 'Due today', dueAt: '2026-03-10' }],
      ['todo_add', { title: 'Next week', dueAt: '2026-03-17' }],
      ['todo_add', { title: 'No date' }],
    ]);
    await call(h, [
      ['reminder_set', { message: 'Later today', fireAt: inMinutes(120) }],
      ['reminder_set', { message: 'Tomorrow', fireAt: inMinutes(24 * 60) }],
      ['birthday_add', { name: 'Soon', month: 3, day: 14 }],
      ['birthday_add', { name: 'Far', month: 6, day: 1 }],
    ]);
    const today = await h.client.call('today.get', {});
    expect(today.date).toBe('2026-03-10');
    expect(today.todos.map((todo) => todo.title)).toEqual(['Overdue', 'Due today']);
    expect(today.reminders.map((reminder) => reminder.message)).toEqual(['Later today']);
    expect(today.birthdays.map((birthday) => birthday.name)).toEqual(['Soon']);
    expect(today).toMatchObject({ briefing: null, inboxCount: 0 });

    // A reminder that fired today stays on the list for the rest of the day.
    clock.advance(3 * HOUR);
    await h.tick();
    expect((await h.client.call('today.get', {})).reminders).toMatchObject([{ message: 'Later today', status: 'fired' }]);
  });

  it('wakes on request from the host', async () => {
    const h = await start();
    await call(h, [['reminder_set', { message: 'After sleep', fireAt: inMinutes(5) }]]);
    clock.advance(HOUR);
    await h.client.call('system.wake', {});
    await expect.poll(() => h.notices.length).toBe(1);
  });
});

describe('shutting down', () => {
  it('stops cleanly even while the scheduler and a task are in the middle of something', async () => {
    const errors: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      const h = await start();
      const task = await addTask(h, ['todos.read']);
      await call(h, [['reminder_set', { message: 'Due at shutdown', fireAt: inMinutes(1) }]]);
      script = (turn) => new Promise((resolve) => turn.signal.addEventListener('abort', () => resolve()));
      await h.client.call('tasks.runNow', { id: task.id });
      clock.advance(2 * MINUTE);

      // Start a pass and close the core without waiting for it.
      void h.tick();
      h.stop();
      harness = undefined;
      await new Promise((resolve) => setTimeout(resolve, 60));
    } finally {
      console.error = original;
    }
    expect(errors).toEqual([]);
  });
});
