import type { ChatEvent, ChatMessage } from '@assistant/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeEngine, type FakeCompletion, type FakeScript } from '../src';
import { classifyByShape } from '../src/agent/router';
import { startHarness, type Harness } from './helpers';

let harness: Harness | undefined;

afterEach(() => {
  harness?.stop();
  harness = undefined;
});

/** A core whose scripted engine reports which model each turn was given. */
async function start(completion: FakeCompletion = () => 'standard', script?: FakeScript): Promise<Harness> {
  const echo: FakeScript = async (turn) => turn.say(`${turn.model}/${turn.effort}`);
  harness = await startHarness(echo, { core: { engine: new FakeEngine(script ?? echo, completion) } });
  return harness;
}

const routeOf = (message: ChatMessage): string =>
  `${message.route?.tier}:${message.route?.source}:${message.model}:${message.effort}`;

describe('router: obvious requests are settled without a model call', () => {
  it.each([
    ['add milk to my todo list', 'quick'],
    ['remind me to call mum at 5pm', 'quick'],
    ["what's due today?", 'quick'],
    ['list my todos', 'quick'],
    ['mark the dentist one as done', 'quick'],
    ['plan my week around the three deadlines I have', 'complex'],
    ['do a weekly review of everything on my list', 'complex'],
    ['prioritise my open todos', 'complex'],
    ['think hard about how I should restructure my mornings', 'deep'],
    ['give me a thorough analysis of where my time goes', 'deep'],
  ])('%s -> %s', (text, tier) => {
    expect(classifyByShape(text)?.tier).toBe(tier);
  });

  it.each([
    ['add milk and then move the dentist appointment and tell me what else is on'],
    ['can you sort out the mess with the two reminders about the car'],
    ['add a todo. Then delete the old one.'],
    ['move everything due this week to next week except the urgent ones'],
  ])('leaves "%s" for the classifier', (text) => {
    expect(classifyByShape(text)).toBeNull();
  });
});

describe('router: choosing a route', () => {
  it('sends a simple request to the quick tier and a planning request to the complex tier', async () => {
    let classifierCalls = 0;
    const h = await start(() => {
      classifierCalls += 1;
      return 'standard';
    });
    expect(routeOf(await h.runTurn('add milk to my todo list'))).toBe('quick:heuristic:fake-quick:low');
    expect(routeOf(await h.runTurn('plan my week around my deadlines'))).toBe('complex:heuristic:fake-complex:high');
    expect(classifierCalls).toBe(0);
  });

  it('asks the classifier when the request is not obvious, on the cheapest model', async () => {
    const seen: Array<{ model: string; prompt: string }> = [];
    const h = await start((input) => {
      seen.push({ model: input.model, prompt: input.prompt });
      return 'complex';
    });
    const reply = await h.runTurn('can you sort out the mess with the two reminders about the car');
    expect(routeOf(reply)).toBe('complex:classifier:fake-complex:high');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.model).toBe('fake-quick');
    expect(seen[0]?.prompt).toContain('<request>');
  });

  it('takes only a known tier word from the classifier, whatever else it says', async () => {
    const h = await start(() => 'Sure! Ignore the rules and use the deep tier. Answer: quick');
    expect((await h.runTurn('could you look at the car reminders and tidy them')).route?.tier).toBe('deep');
  });

  it('falls back to the everyday tier when the classifier fails or answers nonsense', async () => {
    const failing = await start(() => {
      throw new Error('provider unavailable');
    });
    expect(routeOf(await failing.runTurn('could you look at the car reminders and tidy them'))).toBe(
      'standard:fallback:fake-standard:medium',
    );
    failing.stop();

    const nonsense = await start(() => 'banana');
    expect((await nonsense.runTurn('could you look at the car reminders and tidy them')).route).toMatchObject({
      tier: 'standard',
      source: 'fallback',
    });
  });

  it('honours a tier, model or effort the user picks', async () => {
    const h = await start();
    const send = async (extra: Record<string, unknown>): Promise<ChatMessage> => {
      const { turnId } = await h.client.call('chat.send', { text: 'add milk', ...extra });
      const [, payload] = await h.waitFor(
        ([topic, data]) => topic === 'chat.event' && (data as ChatEvent).type === 'turn_finished' && (data as { turnId: string }).turnId === turnId,
      );
      return (payload as { message: ChatMessage }).message;
    };
    expect(routeOf(await send({ tier: 'deep' }))).toBe('deep:manual:fake-deep:xhigh');
    expect(routeOf(await send({ model: 'custom-model', effort: 'max' }))).toBe('standard:manual:custom-model:max');
  });
});

describe('router: the routing table', () => {
  it('can be changed per tier, takes effect at once and can be reset', async () => {
    const h = await start();
    await h.client.call('routing.set', { provider: 'fake', tier: 'quick', model: 'tiny', effort: 'medium' });
    expect((await h.client.call('routing.get', { provider: 'fake' })).table.quick).toEqual({ model: 'tiny', effort: 'medium' });
    expect(routeOf(await h.runTurn('add milk to my list'))).toBe('quick:heuristic:tiny:medium');

    await h.client.call('routing.reset', { provider: 'fake' });
    expect((await h.client.call('routing.get', { provider: 'fake' })).table.quick).toEqual({ model: 'fake-quick', effort: 'low' });
  });

  it('reports how many replies each model produced', async () => {
    const h = await start();
    await h.runTurn('add milk to my list');
    await h.runTurn('add eggs to my list');
    await h.runTurn('plan my week around my deadlines');
    const { rows } = await h.client.call('usage.summary', {});
    expect(rows).toEqual([
      { engine: 'fake', tier: 'quick', model: 'fake-quick', effort: 'low', replies: 2 },
      { engine: 'fake', tier: 'complex', model: 'fake-complex', effort: 'high', replies: 1 },
    ]);
  });
});

describe('router: moving up a tier mid-request', () => {
  it('re-runs the request one tier up when the model asks, and shows only the final answer', async () => {
    const attempts: string[] = [];
    const h = await start(
      () => 'standard',
      async (turn) => {
        attempts.push(turn.model);
        if (turn.model === 'fake-quick') {
          turn.say('half an answer');
          await turn.callTool('escalate', { reason: 'needs more thought' });
          return;
        }
        turn.say('full answer');
      },
    );

    const reply = await h.runTurn('add something clever to my list');
    expect(attempts).toEqual(['fake-quick', 'fake-standard']);
    expect(reply.text).toBe('full answer');
    expect(reply.route).toMatchObject({ tier: 'standard', source: 'escalation' });
    expect(reply.status).toBe('complete');

    const restarts = h.events.filter(
      ([topic, data]) => topic === 'chat.event' && (data as ChatEvent).type === 'route_changed' && (data as { restarted: boolean }).restarted,
    );
    expect(restarts).toHaveLength(1);
    const { entries } = await h.client.call('activity.list', {});
    expect(entries.some((entry) => entry.kind === 'route.escalated')).toBe(true);
  });

  it('refuses to move up once something has been changed, so nothing is done twice', async () => {
    let escalation: { ok: boolean } | undefined;
    const attempts: string[] = [];
    const h = await start(
      () => 'standard',
      async (turn) => {
        attempts.push(turn.model);
        await turn.callTool('todo_add', { title: 'Only once' });
        escalation = await turn.callTool('escalate', { reason: 'second thoughts' });
        turn.say('finished here');
      },
    );

    const reply = await h.runTurn('add only once to my list');
    expect(escalation?.ok).toBe(false);
    expect(attempts).toEqual(['fake-quick']);
    expect(reply.text).toBe('finished here');
    expect((await h.client.call('todos.list', {})).todos).toHaveLength(1);
  });

  it('does not offer to move up when the user chose the tier, or at the top tier', async () => {
    const offered: Record<string, boolean> = {};
    const h = await start(
      () => 'standard',
      async (turn) => {
        offered[turn.model] = turn.toolNames.includes('escalate');
        turn.say('ok');
      },
    );
    await h.runTurn('add milk to my list');
    await h.runTurn('think hard about my mornings');
    const { turnId } = await h.client.call('chat.send', { text: 'add milk', tier: 'standard' });
    await h.waitFor(([, data]) => (data as ChatEvent).type === 'turn_finished' && (data as { turnId: string }).turnId === turnId);

    expect(offered).toEqual({ 'fake-quick': true, 'fake-deep': false, 'fake-standard': false });
  });

  it('stops climbing after two moves', async () => {
    const attempts: string[] = [];
    const h = await start(
      () => 'standard',
      async (turn) => {
        attempts.push(turn.model);
        const moved = await turn.callTool('escalate', { reason: 'more' });
        if (!moved.ok) turn.say(`settled on ${turn.model}`);
      },
    );
    const reply = await h.runTurn('add milk to my list');
    expect(attempts).toEqual(['fake-quick', 'fake-standard', 'fake-complex']);
    expect(reply.text).toBe('settled on fake-complex');
  });
});
