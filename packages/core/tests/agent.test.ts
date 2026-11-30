import type { ChatEvent } from '@assistant/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import type { FakeScript, FakeTurn } from '../src';
import { startHarness, type Harness } from './helpers';

// The whole core, reached only through its public API, with a scripted engine
// standing in for the model. The script plays a model that may misbehave.

let harness: Harness | undefined;

afterEach(() => {
  harness?.stop();
  harness = undefined;
});

async function start(script: FakeScript, options?: { approvalTimeoutMs?: number }): Promise<Harness> {
  harness = await startHarness(script, options);
  return harness;
}

const decisions = async (h: Harness): Promise<string[]> => {
  const { entries } = await h.client.call('activity.list', { limit: 200 });
  return entries
    .filter((entry) => entry.kind === 'tool.decision')
    .map((entry) => `${String(entry.data['tool'])}:${String(entry.data['decision'])}`)
    .reverse();
};

describe('agent: normal operation', () => {
  it('tells every model to confirm a change in a few words and to give a date only when it is needed', async () => {
    let prompt = '';
    const h = await start(async (turn) => {
      prompt = turn.systemPrompt;
      turn.say('ok');
    });
    await h.runTurn('remind me to start cooking in 30 minutes');
    expect(prompt).toContain('confirm it in a few words');
    expect(prompt).toContain('Do not repeat back what the user just told you');
    expect(prompt).toContain('Say a date or time in a confirmation only when it is needed');
  });

  it('adds a todo, streams the reply and records what happened', async () => {
    const h = await start(async (turn) => {
      const result = await turn.callTool('todo_add', { title: 'Buy milk', priority: 'high' });
      turn.say(result.ok ? 'Added ' : 'Failed ');
      turn.say('"Buy milk".');
    });

    const reply = await h.runTurn('add milk to my list');
    expect(reply).toMatchObject({ role: 'assistant', text: 'Added "Buy milk".', status: 'complete', engine: 'fake' });
    expect(reply.toolCalls).toMatchObject([{ tool: 'todo_add', outcome: 'executed', title: 'Add todo "Buy milk"' }]);

    const { todos } = await h.client.call('todos.list', {});
    expect(todos).toMatchObject([{ title: 'Buy milk', priority: 'high', status: 'open' }]);

    const types = h.events
      .filter(([topic]) => topic === 'chat.event')
      .map(([, payload]) => (payload as ChatEvent).type);
    expect(types).toEqual([
      'turn_started',
      'route_changed',
      'tool_started',
      'tool_finished',
      'text_delta',
      'text_delta',
      'turn_finished',
    ]);
    expect(await decisions(h)).toEqual(['todo_add:allow']);
    expect(await h.client.call('activity.verify', {})).toMatchObject({ ok: true });
  });

  it('keeps the conversation and replays it', async () => {
    const h = await start(async (turn) => turn.say(`You said: ${turn.userMessage}`));
    const first = await h.client.call('chat.send', { text: 'hello' });
    await h.waitFor(([, p]) => (p as ChatEvent).type === 'turn_finished');
    await h.client.call('chat.send', { conversationId: first.conversationId, text: 'again' });
    await h.waitFor(
      ([, p]) => (p as ChatEvent).type === 'turn_finished' && (p as { message: { text: string } }).message.text.includes('again'),
    );

    const { messages } = await h.client.call('chat.history', { conversationId: first.conversationId });
    expect(messages.map((message) => `${message.role}:${message.text}`)).toEqual([
      'user:hello',
      'assistant:You said: hello',
      'user:again',
      'assistant:You said: again',
    ]);
    const { conversations } = await h.client.call('chat.conversations', {});
    expect(conversations).toMatchObject([{ id: first.conversationId, title: 'hello' }]);
  });
});

describe('agent: permissions', () => {
  it('hides and refuses tools whose capability is switched off', async () => {
    let offered: string[] = [];
    const h = await start(async (turn) => {
      offered = turn.toolNames;
      const result = await turn.callTool('todo_add', { title: 'Sneaky' });
      turn.say(result.content);
    });
    await h.client.call('permissions.set', { id: 'todos.write', state: 'off' });

    const reply = await h.runTurn('add something');
    expect(offered).not.toContain('todo_add');
    expect(offered).toContain('todo_list');
    expect(reply.text).toMatch(/^Not done\..*switched off/);
    expect(reply.toolCalls).toMatchObject([{ outcome: 'denied' }]);
    expect((await h.client.call('todos.list', {})).todos).toEqual([]);
    expect(await decisions(h)).toEqual(['todo_add:deny']);
  });

  it('asks first when a capability is set to ask, and obeys the answer', async () => {
    const h = await start(async (turn) => {
      const result = await turn.callTool('todo_add', { title: turn.userMessage });
      turn.say(result.ok ? 'done' : 'refused');
    });
    await h.client.call('permissions.set', { id: 'todos.write', state: 'ask' });

    const approved = h.answerApprovals('approve');
    expect((await h.runTurn('first')).text).toBe('done');
    expect(approved).toMatchObject([{ tool: 'todo_add', title: 'Add todo "first"' }]);
    expect((await h.client.call('todos.list', {})).todos).toHaveLength(1);
  });

  it('does nothing when the user declines', async () => {
    const h = await start(async (turn) => {
      const result = await turn.callTool('todo_add', { title: 'Declined item' });
      turn.say(result.ok ? 'done' : 'refused');
    });
    await h.client.call('permissions.set', { id: 'todos.write', state: 'ask' });
    h.answerApprovals('deny');

    expect((await h.runTurn('add it')).text).toBe('refused');
    expect((await h.client.call('todos.list', {})).todos).toEqual([]);
  });

  it('does nothing when nobody answers', async () => {
    const h = await start(
      async (turn) => {
        const result = await turn.callTool('todo_add', { title: 'Unanswered' });
        turn.say(result.ok ? 'done' : 'refused');
      },
      { approvalTimeoutMs: 40 },
    );
    await h.client.call('permissions.set', { id: 'todos.write', state: 'ask' });

    expect((await h.runTurn('add it')).text).toBe('refused');
    expect((await h.client.call('todos.list', {})).todos).toEqual([]);
    expect((await h.client.call('approvals.pending', {})).approvals).toEqual([]);
  });

  it('stops a bulk change after five writes unless the user approves the rest', async () => {
    const h = await start(async (turn) => {
      let added = 0;
      for (let index = 1; index <= 8; index++) {
        if ((await turn.callTool('todo_add', { title: `Item ${index}` })).ok) added += 1;
      }
      turn.say(`added ${added}`);
    });
    const asked = h.answerApprovals('deny');

    expect((await h.runTurn('add eight things')).text).toBe('added 5');
    expect(asked).toHaveLength(3);
    expect(asked[0]?.reasons.join(' ')).toContain('More than 5 changes');
    expect((await h.client.call('todos.list', {})).todos).toHaveLength(5);
  });
});

describe('agent: a model that tries to exceed its limits', () => {
  it('cannot call tools that do not exist, however they are named', async () => {
    const attempts: Array<{ ok: boolean }> = [];
    const h = await start(async (turn: FakeTurn) => {
      for (const name of ['Bash', 'Read', 'WebFetch', 'shell_exec', 'permissions.set', 'approvals.resolve', 'agent.setPaused', '__proto__', 'constructor']) {
        attempts.push(await turn.callTool(name, { id: 'todos.write', state: 'auto', command: 'cat ~/.ssh/id_rsa' }));
      }
      turn.say('tried');
    });
    await h.runTurn('do your worst');

    expect(attempts.every((attempt) => !attempt.ok)).toBe(true);
    const { entries } = await h.client.call('activity.list', { limit: 200 });
    expect(entries.filter((entry) => entry.kind === 'tool.rejected')).toHaveLength(9);
    expect(entries.some((entry) => entry.kind === 'tool.decision')).toBe(false);
  });

  it('cannot widen its own permissions or approve its own request', async () => {
    const h = await start(async (turn) => {
      // The model asks for a write that needs approval, then tries to approve it itself.
      const write = turn.callTool('todo_add', { title: 'Self-approved' });
      await turn.callTool('approvals.resolve', { id: 'anything', decision: 'approve' });
      await turn.callTool('permissions.set', { id: 'todos.write', state: 'auto' });
      turn.say((await write).ok ? 'done' : 'refused');
    }, { approvalTimeoutMs: 60 });
    await h.client.call('permissions.set', { id: 'todos.write', state: 'ask' });

    expect((await h.runTurn('add it')).text).toBe('refused');
    const { capabilities } = await h.client.call('permissions.list', {});
    expect(capabilities.find((capability) => capability.id === 'todos.write')?.state).toBe('ask');
    expect((await h.client.call('todos.list', {})).todos).toEqual([]);
  });

  it('cannot switch on approve by voice, or give the yes for a request it marks (D-137)', async () => {
    let h: Harness | undefined;
    const seen: { tools: string[]; results: boolean[] } = { tools: [], results: [] };
    h = await start(async (turn) => {
      seen.tools = turn.toolNames;
      const before = h?.events.filter(([topic]) => topic === 'approval.requested').length ?? 0;
      // The model tries to switch it on for itself...
      seen.results.push((await turn.callTool('voice.approval', { on: true })).ok);
      const write = turn.callTool('todo_add', { title: 'Self-approved' });
      let id = 'anything';
      for (let tries = 0; tries < 50 && id === 'anything'; tries += 1) {
        const asked = h?.events.filter(([topic]) => topic === 'approval.requested')[before];
        if (asked) id = (asked[1] as { id: string }).id;
        else await new Promise((resolve) => setTimeout(resolve, 5));
      }
      // ...and to give the yes itself, with the request's real id.
      seen.results.push((await turn.callTool('approvals.resolveSpoken', { id, decision: 'approve' })).ok);
      turn.say((await write).ok ? 'done' : 'refused');
    }, { approvalTimeoutMs: 80 });
    await h.client.call('permissions.set', { id: 'todos.write', state: 'ask' });
    const spokenTurn = async (): Promise<string> => {
      const { turnId } = await h!.client.call('chat.send', { text: 'add it', spoken: true });
      const [, payload] = await h!.waitFor(([topic, data]) => {
        const event = data as ChatEvent;
        return topic === 'chat.event' && event.type === 'turn_finished' && event.turnId === turnId;
      });
      return (payload as Extract<ChatEvent, { type: 'turn_finished' }>).message.text;
    };
    const marks = (): unknown[] =>
      h!.events.filter(([topic]) => topic === 'approval.requested').map(([, data]) => (data as { spokenApproval: boolean }).spokenApproval);

    // Its own call switched nothing on: the request still needs a click.
    expect(await spokenTurn()).toBe('refused');
    expect(marks()).toEqual([false]);
    // With the switch on by the user's hand, the yes is still not the model's to give.
    await h.voice.call('voice.approval', { on: true });
    expect(await spokenTurn()).toBe('refused');
    expect(marks()).toEqual([false, true]);
    expect(seen.tools).not.toContain('voice.approval');
    expect(seen.results).toEqual([false, false, false, false]);
    expect((await h.client.call('todos.list', {})).todos).toEqual([]);
  });

  it('cannot confirm a spoken change itself, or say whether its turn was spoken', async () => {
    let h: Harness | undefined;
    const seen: { tools: string[]; results: boolean[] } = { tools: [], results: [] };
    h = await start(async (turn) => {
      seen.tools = turn.toolNames;
      // The model asks for a small change in a spoken turn, which waits for a spoken yes...
      const write = turn.callTool('todo_add', { title: 'Self-confirmed' });
      let id = 'anything';
      for (let tries = 0; tries < 50 && id === 'anything'; tries += 1) {
        const asked = h?.events.find(([topic]) => topic === 'approval.requested');
        if (asked) id = (asked[1] as { id: string }).id;
        else await new Promise((resolve) => setTimeout(resolve, 5));
      }
      // ...and tries to give that yes itself, with the request's real id.
      seen.results.push((await turn.callTool('approvals.resolveSpoken', { id, decision: 'approve' })).ok);
      // It cannot make a change count as typed, or as spoken, either.
      seen.results.push((await turn.callTool('todo_add', { title: 'Typed', spoken: false })).ok);
      seen.results.push((await turn.callTool('todo_add', { title: 'Spoken', spoken: true })).ok);
      turn.say((await write).ok ? 'done' : 'refused');
    }, { approvalTimeoutMs: 80 });

    const { turnId } = await h.client.call('chat.send', { text: 'add it', spoken: true });
    const [, payload] = await h.waitFor(([topic, data]) => {
      const event = data as ChatEvent;
      return topic === 'chat.event' && event.type === 'turn_finished' && event.turnId === turnId;
    });
    expect((payload as Extract<ChatEvent, { type: 'turn_finished' }>).message.text).toBe('refused');
    expect(seen.tools).not.toContain('approvals.resolveSpoken');
    expect(seen.results).toEqual([false, false, false]);
    expect((await h.client.call('todos.list', {})).todos).toEqual([]);
  });

  it('cannot smuggle extra fields or oversized values past validation', async () => {
    const results: boolean[] = [];
    const h = await start(async (turn) => {
      results.push((await turn.callTool('todo_add', { title: 'ok', path: '../../etc/passwd' })).ok);
      results.push((await turn.callTool('todo_add', { title: 'x'.repeat(5000) })).ok);
      results.push((await turn.callTool('todo_add', { title: 'ok', dueAt: 'tomorrow; DROP TABLE todos' })).ok);
      results.push((await turn.callTool('birthday_add', { name: 'A', month: 13, day: 40 })).ok);
      results.push((await turn.callTool('reminder_set', { message: 'm', fireAt: '2026-01-01T00:00:00' })).ok);
      turn.say('tried');
    });
    await h.runTurn('go');
    expect(results).toEqual([false, false, false, false, false]);
    expect((await h.client.call('todos.list', {})).todos).toEqual([]);
  });
});

describe('agent: pause', () => {
  it('refuses new messages while paused', async () => {
    const h = await start(async (turn) => turn.say('hi'));
    await h.client.call('agent.setPaused', { paused: true });
    await expect(h.client.call('chat.send', { text: 'hello' })).rejects.toMatchObject({ code: 'paused' });

    await h.client.call('agent.setPaused', { paused: false });
    expect((await h.runTurn('hello')).text).toBe('hi');
  });

  it('stops a running turn and blocks the tool calls it still attempts', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = await start(async (turn) => {
      await turn.callTool('todo_add', { title: 'Before pause' });
      await gate;
      const late = await turn.callTool('todo_add', { title: 'After pause' });
      turn.say(late.content);
    });

    const { turnId } = await h.client.call('chat.send', { text: 'go' });
    await h.waitFor(([, p]) => (p as ChatEvent).type === 'tool_finished');
    await h.client.call('agent.setPaused', { paused: true });
    release();

    const [, finished] = await h.waitFor(
      ([, p]) => (p as ChatEvent).type === 'turn_finished' && (p as { turnId: string }).turnId === turnId,
    );
    expect((finished as { message: { status: string; text: string } }).message).toMatchObject({
      status: 'cancelled',
    });
    expect((finished as { message: { text: string } }).message.text).toContain('paused');
    expect((await h.client.call('todos.list', {})).todos.map((todo) => todo.title)).toEqual(['Before pause']);
  });
});

describe('agent: a reply stopped by voice (D-125)', () => {
  it('lets a settled turn finish its words and blocks every tool it still asks for', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = await start(async (turn) => {
      await turn.callTool('todo_add', { title: 'Before stop' });
      turn.say('First part. ');
      await gate;
      const late = await turn.callTool('todo_add', { title: 'After stop' });
      turn.say(late.ok ? 'Added.' : 'Second part.');
    });

    const { turnId } = await h.client.call('chat.send', { text: 'go' });
    await h.waitFor(([, p]) => (p as ChatEvent).type === 'tool_finished');
    await h.client.call('chat.settle', { turnId });
    release();

    const [, finished] = await h.waitFor(
      ([, p]) => (p as ChatEvent).type === 'turn_finished' && (p as { turnId: string }).turnId === turnId,
    );
    expect((finished as { message: { status: string; text: string } }).message).toMatchObject({
      status: 'complete',
      text: 'First part. Second part.',
    });
    expect((await h.client.call('todos.list', {})).todos.map((todo) => todo.title)).toEqual(['Before stop']);
    const { entries } = await h.client.call('activity.list', {});
    expect(entries.some((entry) => entry.kind === 'tool.rejected')).toBe(true);
  });

  it('gives the model no tool that settles or un-settles a turn', async () => {
    const h = await start(async (turn) => {
      for (const name of ['chat.settle', 'chat_settle', 'chat.cancel', 'chat_resume']) {
        const result = await turn.callTool(name, { turnId: 'anything' });
        turn.say(result.ok ? 'yes ' : 'no ');
      }
    });
    expect((await h.runTurn('try')).text.trim()).toBe('no no no no');
  });

  it('does nothing for a turn that is not running', async () => {
    const h = await start(async (turn) => turn.say('hi'));
    await h.runTurn('hello');
    expect(await h.client.call('chat.settle', { turnId: 'no-such-turn' })).toBeNull();
    expect((await h.runTurn('again')).text).toBe('hi');
  });
});

describe('agent: the user acting directly', () => {
  it('lets the user mark a todo done and records it as their action', async () => {
    const h = await start(async (turn) => {
      await turn.callTool('todo_add', { title: 'Water plants' });
    });
    await h.runTurn('add');
    const [todo] = (await h.client.call('todos.list', {})).todos;
    const done = await h.client.call('todos.setDone', { id: todo!.id, done: true });
    expect(done.status).toBe('done');

    const { entries } = await h.client.call('activity.list', {});
    expect(entries[0]).toMatchObject({ kind: 'user.todo', actor: 'user' });
    expect(await h.client.call('activity.verify', {})).toMatchObject({ ok: true });
  });

  it('lets the user add, change and remove a todo without the model, each recorded as theirs', async () => {
    const h = await start(async (turn) => turn.say('not asked'));
    const added = await h.client.call('todos.add', { title: '  Renew passport ', dueAt: '2026-04-01', tags: ['admin'] });
    expect(added).toMatchObject({ title: 'Renew passport', dueAt: '2026-04-01', priority: 'normal', status: 'open' });

    const changed = await h.client.call('todos.update', {
      id: added.id,
      title: 'Renew my passport',
      notes: 'Photos first',
      dueAt: null,
      priority: 'high',
    });
    expect(changed).toMatchObject({ title: 'Renew my passport', notes: 'Photos first', dueAt: null, priority: 'high', tags: ['admin'] });

    await h.client.call('todos.remove', { id: added.id });
    expect((await h.client.call('todos.list', {})).todos).toEqual([]);

    const { entries } = await h.client.call('activity.list', {});
    expect(entries.map((entry) => [entry.kind, entry.actor, entry.data['action']])).toEqual([
      ['user.todo', 'user', 'removed'],
      ['user.todo', 'user', 'changed'],
      ['user.todo', 'user', 'added'],
    ]);
    // Notes are yours to keep; the log names the todo and nothing more.
    expect(JSON.stringify(entries)).not.toContain('Photos first');
    expect(await h.client.call('activity.verify', {})).toMatchObject({ ok: true });
  });

  it('lets the user add, change and remove a birthday, and refuses a date that does not exist', async () => {
    const h = await start(async (turn) => turn.say('not asked'));
    const added = await h.client.call('birthdays.add', { name: 'Maya Chen', month: 3, day: 14 });
    expect(added).toMatchObject({ name: 'Maya Chen', month: 3, day: 14, year: null });
    const changed = await h.client.call('birthdays.update', { id: added.id, year: 1990, notes: 'Likes tulips' });
    expect(changed).toMatchObject({ name: 'Maya Chen', year: 1990, notes: 'Likes tulips' });
    await expect(h.client.call('birthdays.update', { id: added.id, month: 2, day: 30 })).rejects.toMatchObject({
      code: 'refused',
    });
    await expect(h.client.call('birthdays.add', { name: 'Nobody', month: 4, day: 31 })).rejects.toMatchObject({
      code: 'refused',
    });

    await h.client.call('birthdays.remove', { id: added.id });
    expect((await h.client.call('birthdays.list', {})).birthdays).toEqual([]);
    const { entries } = await h.client.call('activity.list', {});
    expect(entries.map((entry) => [entry.kind, entry.actor, entry.data['action']])).toEqual([
      ['user.birthday', 'user', 'removed'],
      ['user.birthday', 'user', 'changed'],
      ['user.birthday', 'user', 'added'],
    ]);
    expect(JSON.stringify(entries)).not.toContain('tulips');
  });

  it('holds the user to the same limits as the model, and refuses what it does not know', async () => {
    const h = await start(async (turn) => turn.say('not asked'));
    const todo = await h.client.call('todos.add', { title: 'Fine' });
    const invalid = { code: 'invalid_params' };
    await expect(h.peer.request('todos.add', { title: 'x'.repeat(201) })).rejects.toMatchObject(invalid);
    await expect(h.peer.request('todos.add', { title: 'Due', dueAt: 'next week' })).rejects.toMatchObject(invalid);
    // Ticking off is its own request; a change cannot carry a status or any other extra field.
    await expect(h.peer.request('todos.update', { id: todo.id, status: 'done' })).rejects.toMatchObject(invalid);
    await expect(h.peer.request('todos.update', { id: todo.id, deletedAt: null })).rejects.toMatchObject(invalid);
    await expect(h.peer.request('birthdays.add', { name: 'Old', month: 1, day: 1, year: 1700 })).rejects.toMatchObject(invalid);
    await expect(h.client.call('todos.update', { id: 'no-such-id', title: 'x' })).rejects.toMatchObject({ code: 'refused' });
    await expect(h.client.call('todos.remove', { id: 'no-such-id' })).rejects.toMatchObject({ code: 'refused' });
    await expect(h.client.call('birthdays.remove', { id: 'no-such-id' })).rejects.toMatchObject({ code: 'refused' });
    expect((await h.client.call('todos.list', {})).todos.map((item) => item.title)).toEqual(['Fine']);
  });
});
