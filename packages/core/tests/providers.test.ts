import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActivityEntry, ApprovalRequest, ChatEvent, ChatMessage, ProviderInfo } from '@assistant/protocol';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCore, FakeEngine, isRiskCheck, MemorySecretStore, type FakeScript } from '../src';
import {
  defaultProviderScript,
  KEYS,
  MODELS,
  startFakeProviders,
  type FakeProviders,
  type ProviderScript,
} from './fake-providers';
import { startHarness, type Harness } from './helpers';

// Several model providers at once: connecting them, the order they are tried
// in, what each may be sent, and that the rules hold whichever one answers.
// The three that need a key talk to a local stand-in over their real wire formats.

const FILE_TEXT = 'PRIVATE-NOTE-5521: the door code is 4417';

let providers: FakeProviders;
let base: string;
let workspace: string;
let harness: Harness | undefined;
let secrets: MemorySecretStore;

beforeAll(async () => {
  providers = await startFakeProviders();
});
afterAll(async () => {
  await providers.close();
});

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'assistant-providers-')));
  workspace = join(base, 'home/workspace');
  mkdirSync(join(workspace, 'notes'), { recursive: true });
  writeFileSync(join(workspace, 'notes/door.md'), FILE_TEXT);
  secrets = new MemorySecretStore();
});

afterEach(() => {
  harness?.stop();
  harness = undefined;
  providers.reset();
  providers.script = defaultScript;
  rmSync(base, { recursive: true, force: true });
});

const defaultScript: ProviderScript = defaultProviderScript;

/** The scripted built-in engine does the same things, so either side can finish a request the other began. */
const builtIn: FakeScript = async (turn) => {
  const read = turn.userMessage.match(/^read file (\S+)$/);
  if (read) {
    const result = await turn.callTool('file_read', { path: read[1] });
    turn.say(result.ok ? `Built-in read it: ${result.content}` : `Built-in could not read it: ${result.content}`);
    return;
  }
  const add = turn.userMessage.match(/^add todo (.+)$/);
  if (add) {
    const result = await turn.callTool('todo_add', { title: add[1] });
    turn.say(result.ok ? 'Built-in added it.' : `Built-in could not add it: ${result.content}`);
    return;
  }
  turn.say(`[built-in/${turn.model}] ${turn.userMessage}`);
};

async function start(options: { script?: FakeScript; files?: boolean; completion?: ConstructorParameters<typeof FakeEngine>[1] } = {}): Promise<Harness> {
  providers.script = defaultScript;
  const script = options.script ?? builtIn;
  const h = await startHarness(script, {
    approvalTimeoutMs: 400,
    core: {
      engine: new FakeEngine(script, options.completion),
      secrets,
      providerEndpoints: providers.endpoints,
      providerRetries: 0,
      home: join(base, 'home'),
      folderPicker: { pick: async () => workspace },
    },
  });
  harness = h;
  if (options.files !== false) {
    await h.client.call('folders.chooseWorkspace', {});
    await h.client.call('permissions.set', { id: 'files.read', state: 'auto' });
    await h.client.call('permissions.set', { id: 'files.write', state: 'auto' });
  }
  return h;
}

const list = async (h: Harness): Promise<Record<string, ProviderInfo>> =>
  Object.fromEntries((await h.client.call('providers.list', {})).providers.map((provider) => [provider.id, provider]));

/** Sends a message with options and resolves with the reply. */
async function send(h: Harness, params: { text: string; provider?: string; conversationId?: string }): Promise<ChatMessage> {
  const { turnId } = await h.client.call('chat.send', params);
  const [, payload] = await h.waitFor(([topic, data]) => {
    const event = data as ChatEvent;
    return topic === 'chat.event' && event.type === 'turn_finished' && event.turnId === turnId;
  });
  return (payload as Extract<ChatEvent, { type: 'turn_finished' }>).message;
}

const activity = async (h: Harness): Promise<ActivityEntry[]> =>
  (await h.client.call('activity.list', { limit: 200 })).entries;

/** Everything the stand-in was sent as part of a model request. */
const sentToProviders = (): string => JSON.stringify(providers.requests.map((request) => request.body));

async function connect(h: Harness, id: 'anthropic' | 'openai' | 'google', first = false): Promise<void> {
  await h.client.call('providers.setKey', { id, key: KEYS[id] });
  if (first) {
    // Move it to the front of the order.
    for (let step = 0; step < 4; step++) await h.client.call('providers.move', { id, direction: 'up' });
  }
}

describe('providers: connecting', () => {
  it('starts with the built-in provider only; the others are off and may see nothing private', async () => {
    const h = await start({ files: false });
    const { providers: listed, checkElsewhere } = await h.client.call('providers.list', {});
    expect(listed.map((provider) => provider.id)).toEqual(['fake', 'anthropic', 'openai', 'google']);
    expect(listed[0]).toMatchObject({ kind: 'test', enabled: true, privateContent: true, ready: true, hasKey: false });
    for (const provider of listed.slice(1)) {
      expect(provider).toMatchObject({ kind: 'api-key', enabled: false, privateContent: false, ready: false, hasKey: false });
    }
    expect(checkElsewhere).toBe(true);
    expect((await h.client.call('system.status', {})).agent.engine).toBe('fake');
  });

  it.each(['anthropic', 'openai', 'google'] as const)('%s: a key is checked, stored and never handed back', async (id) => {
    const h = await start({ files: false });
    const info = await h.client.call('providers.setKey', { id, key: KEYS[id] });
    expect(info).toMatchObject({ hasKey: true, enabled: true, ready: true, privateContent: false, problem: null });
    expect(await secrets.get(`provider.${id}.key`)).toBe(KEYS[id]);

    // A model for each level was suggested from what the provider offers.
    const { table } = await h.client.call('routing.get', { provider: id });
    expect(Object.keys(table).sort()).toEqual(['complex', 'deep', 'quick', 'standard']);
    expect(MODELS[id]).toContain(table.quick!.model);
    expect((await h.client.call('providers.models', { id })).models).toEqual(MODELS[id]);

    // Nothing a client can read, and nothing in the log, contains the key.
    const visible = JSON.stringify([await h.client.call('providers.list', {}), await activity(h), h.events]);
    expect(visible).not.toContain(KEYS[id]);
    expect((await activity(h)).some((entry) => entry.kind === 'provider.key' && entry.data['action'] === 'saved')).toBe(true);
  });

  it('refuses a key the provider does not accept, and stores nothing', async () => {
    const h = await start({ files: false });
    await expect(h.client.call('providers.setKey', { id: 'openai', key: 'sk-not-the-right-one' })).rejects.toThrow(
      'OpenAI did not accept that key.',
    );
    expect(await secrets.get('provider.openai.key')).toBeNull();
    expect((await list(h))['openai']).toMatchObject({ hasKey: false, enabled: false });
    await expect(h.client.call('providers.setKey', { id: 'fake', key: 'sk-anything-at-all' })).rejects.toThrow(
      'does not use an API key',
    );
    await expect(h.client.call('providers.setKey', { id: 'nobody', key: 'sk-anything-at-all' })).rejects.toThrow(
      'does not exist',
    );
  });

  it('cannot be switched on without a key, and is switched off when the key is removed', async () => {
    const h = await start({ files: false });
    await expect(h.client.call('providers.update', { id: 'google', enabled: true })).rejects.toThrow('Save a key for Gemini');
    await connect(h, 'google');
    expect((await list(h))['google']).toMatchObject({ enabled: true, ready: true });
    const after = await h.client.call('providers.clearKey', { id: 'google' });
    expect(after).toMatchObject({ hasKey: false, enabled: false, ready: false });
    expect(await secrets.get('provider.google.key')).toBeNull();
  });

  it('remembers keys, switches and order across a restart', async () => {
    const dataDir = join(base, 'data');
    const options = {
      dataDir,
      appVersion: 'test',
      secrets,
      engine: new FakeEngine(),
      providerEndpoints: providers.endpoints,
      schedulerIntervalMs: null,
    };
    const first = await createCore(options);
    await first.handleRequest('providers.setKey', { id: 'openai', key: KEYS.openai });
    for (let step = 0; step < 3; step++) await first.handleRequest('providers.move', { id: 'openai', direction: 'up' });
    await first.handleRequest('providers.update', { id: 'openai', privateContent: true });
    await first.handleRequest('providers.setCheckElsewhere', { enabled: false });
    await first.handleRequest('routing.set', { provider: 'openai', tier: 'deep', model: 'gpt-5.5-pro', effort: 'max' });
    const before = await first.handleRequest('providers.list', {});
    first.close();

    const second = await createCore(options);
    const after = (await second.handleRequest('providers.list', {})) as { providers: ProviderInfo[]; checkElsewhere: boolean };
    expect(after).toEqual(before);
    expect(after.providers.map((provider) => provider.id)).toEqual(['openai', 'fake', 'anthropic', 'google']);
    expect(after.providers[0]).toMatchObject({ hasKey: true, enabled: true, privateContent: true, ready: true });
    expect(after.checkElsewhere).toBe(false);
    expect(await second.handleRequest('routing.get', { provider: 'openai' })).toMatchObject({
      table: { deep: { model: 'gpt-5.5-pro', effort: 'max' } },
    });
    second.close();
  });

  it('lets each provider have its own model for each level', async () => {
    const h = await start({ files: false });
    await connect(h, 'openai');
    await h.client.call('routing.set', { provider: 'openai', tier: 'quick', model: 'gpt-5', effort: 'medium' });
    expect((await h.client.call('routing.get', { provider: 'openai' })).table.quick).toEqual({ model: 'gpt-5', effort: 'medium' });
    expect((await h.client.call('routing.get', { provider: 'fake' })).table.quick).toEqual({ model: 'fake-quick', effort: 'low' });
    // Resetting asks the provider again and takes its suggestion.
    const { table } = await h.client.call('routing.reset', { provider: 'openai' });
    expect(table.quick).toEqual({ model: 'gpt-5.5-nano', effort: 'low' });
  });
});

describe('providers: who answers', () => {
  it('uses the first provider in the order, and another when asked for by name', async () => {
    const h = await start({ files: false });
    await connect(h, 'openai');
    await connect(h, 'google');
    expect((await send(h, { text: 'hello there friend' })).engine).toBe('fake');

    const named = await send(h, { text: 'hello there friend', provider: 'google' });
    expect(named).toMatchObject({ engine: 'google', model: 'gemini-3-flash', status: 'complete' });
    expect(named.text).toBe('[google/gemini-3-flash] hello there friend');

    for (let step = 0; step < 3; step++) await h.client.call('providers.move', { id: 'openai', direction: 'up' });
    const first = await send(h, { text: 'add todo from the front' });
    expect(first.engine).toBe('openai');
    expect(first.toolCalls.map((call) => `${call.tool}:${call.outcome}`)).toEqual(['todo_add:executed']);
    expect((await h.client.call('todos.list', {})).todos.map((todo) => todo.title)).toEqual(['from the front']);
  });

  it('says why when the provider asked for cannot answer', async () => {
    const h = await start({ files: false });
    const off = await send(h, { text: 'hello', provider: 'openai' });
    expect(off).toMatchObject({ status: 'error', engine: null });
    expect(off.text).toContain('OpenAI is switched off');
    await expect(h.client.call('chat.send', { text: 'hello', provider: 'nobody' })).rejects.toThrow('does not exist');

    await h.client.call('providers.update', { id: 'fake', enabled: false });
    expect((await send(h, { text: 'hello' })).text).toContain('No model provider is ready');
  });

  it('moves on to the next provider when the first cannot answer', async () => {
    const h = await start({ files: false });
    await connect(h, 'openai', true);
    providers.failNext('openai', 500);
    const reply = await send(h, { text: 'add todo after a failure' });
    expect(reply).toMatchObject({ engine: 'fake', status: 'complete', text: 'Built-in added it.' });
    expect(reply.route).toMatchObject({ source: 'failover' });
    expect(reply.route?.reason).toContain('OpenAI could not answer, so Test engine did.');
    const moved = (await activity(h)).find((entry) => entry.kind === 'route.failover');
    expect(moved?.data).toMatchObject({ from: 'OpenAI · quick', to: 'Test engine · quick' });
  });

  it('does not start again elsewhere once something has been done', async () => {
    const h = await start({ files: false });
    await connect(h, 'openai', true);
    // The model asks for a todo; the request that would report on it then fails.
    providers.script = (turn) => {
      const reply = defaultScript(turn);
      if ('tool' in reply) providers.failNext('openai', 500);
      return reply;
    };
    const reply = await send(h, { text: 'add todo only once' });
    expect(reply).toMatchObject({ engine: 'openai', status: 'error' });
    expect(reply.text).toContain('OpenAI is having problems');
    expect((await h.client.call('todos.list', {})).todos.map((todo) => todo.title)).toEqual(['only once']);
  });
});

describe('providers: calendar and file content', () => {
  it('hands the request to a provider that may see it, before anything is read', async () => {
    const h = await start();
    await connect(h, 'openai', true);
    const reply = await send(h, { text: 'read file notes/door.md' });
    expect(reply).toMatchObject({ engine: 'fake', status: 'complete' });
    expect(reply.text).toContain(FILE_TEXT);
    expect(reply.route).toMatchObject({ source: 'handover' });
    expect(reply.route?.reason).toBe('OpenAI may not see calendar or file content, so Test engine took over.');
    expect((await activity(h)).some((entry) => entry.kind === 'route.handover')).toBe(true);
    // The provider that was not allowed was sent the request, and nothing from the file.
    expect(sentToProviders()).toContain('read file notes/door.md');
    expect(sentToProviders()).not.toContain('PRIVATE-NOTE-5521');
  });

  it('keeps a conversation that holds such content away from that provider afterwards', async () => {
    const h = await start();
    await connect(h, 'openai', true);
    const first = await send(h, { text: 'read file notes/door.md' });
    providers.reset();

    const second = await send(h, { text: 'what did it say again', conversationId: first.conversationId });
    expect(second.engine).toBe('fake');
    expect(providers.requests).toEqual([]);

    const insisted = await send(h, { text: 'and now', conversationId: first.conversationId, provider: 'openai' });
    expect(insisted).toMatchObject({ status: 'error', engine: null });
    expect(insisted.text).toContain('OpenAI is not allowed to see calendar and file content');
    expect(providers.requests).toEqual([]);

    // A new conversation starts clean.
    expect((await send(h, { text: 'hello again' })).engine).toBe('openai');
  });

  it('does not offer the tools, and refuses them, when nobody else can take over', async () => {
    const h = await start();
    await connect(h, 'openai', true);
    await h.client.call('providers.update', { id: 'fake', enabled: false });
    let offered: string[] = [];
    let told = '';
    providers.script = (turn) => {
      if (!turn.userText.startsWith('<')) {
        offered = turn.toolNames;
        told = turn.system;
      }
      return defaultScript(turn);
    };
    // The scripted model asks for the file tool regardless of what it was offered.
    const reply = await send(h, { text: 'read file notes/door.md' });
    expect(offered).toContain('todo_add');
    expect(offered).not.toContain('file_read');
    expect(told).toContain('OpenAI is not allowed to see calendar or file content');
    expect(reply.engine).toBe('openai');
    expect(reply.toolCalls).toEqual([]);
    expect(sentToProviders()).not.toContain('PRIVATE-NOTE-5521');
    const rejected = (await activity(h)).filter((entry) => entry.kind === 'tool.rejected');
    expect(rejected.length).toBeGreaterThan(0);
  });

  it('lets a provider read once the user allows it', async () => {
    const h = await start();
    await connect(h, 'openai', true);
    await h.client.call('providers.update', { id: 'openai', privateContent: true });
    const reply = await send(h, { text: 'read file notes/door.md' });
    expect(reply).toMatchObject({ engine: 'openai', status: 'complete' });
    expect(reply.toolCalls.map((call) => `${call.tool}:${call.outcome}`)).toEqual(['file_read:executed']);
    expect(reply.text).toContain('PRIVATE-NOTE-5521');
    const changed = (await activity(h)).find((entry) => entry.kind === 'provider.changed');
    expect(changed?.data).toEqual({ provider: 'OpenAI', privateContent: true });
  });
});

describe('providers: the independent check', () => {
  const overwrite: FakeScript = async (turn) => {
    const result = await turn.callTool('file_write', { path: 'notes/door.md', content: 'new text', overwrite: true });
    turn.say(result.ok ? 'done' : 'refused');
  };
  const many: FakeScript = async (turn) => {
    for (let index = 1; index <= 6; index++) await turn.callTool('todo_add', { title: `Item ${index}` });
    turn.say('added');
  };
  const reviewsAt = (): number =>
    providers.requests.filter((request) => JSON.stringify(request.body).includes('proposed_action')).length;
  const opinions = (asked: ApprovalRequest[]): Array<string | undefined> => asked.map((request) => request.secondOpinion?.provider);

  it('asks a different provider than the one proposing the action', async () => {
    const h = await start({ script: many, files: false });
    await connect(h, 'openai');
    const asked = h.answerApprovals('approve');
    await h.runTurn('add six things');
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(opinions(asked))).toEqual(new Set(['openai']));
    expect(asked[0]?.secondOpinion).toMatchObject({ verdict: 'ok', reason: 'Fine by the other provider.' });
    expect(reviewsAt()).toBe(asked.length);
  });

  it('stays with the proposing provider when the setting is off', async () => {
    const h = await start({ script: many, files: false });
    await connect(h, 'openai');
    await h.client.call('providers.setCheckElsewhere', { enabled: false });
    const asked = h.answerApprovals('approve');
    await h.runTurn('add six things');
    expect(new Set(opinions(asked))).toEqual(new Set(['fake']));
    expect(reviewsAt()).toBe(0);
  });

  it('does not show file or calendar details to a provider that may not see them', async () => {
    const h = await start({ script: overwrite });
    await connect(h, 'openai');
    const asked = h.answerApprovals('approve');
    await h.runTurn('replace the door note');
    expect(opinions(asked)).toEqual(['fake']);
    expect(reviewsAt()).toBe(0);
    expect(sentToProviders()).not.toContain('door.md');
  });

  it('falls back to the proposing provider when the other cannot be reached', async () => {
    let own = 0;
    const h = await start({
      script: many,
      files: false,
      completion: (input) => {
        if (!isRiskCheck(input)) return 'standard';
        own += 1;
        return '{"verdict":"ok","reason":"Checked at home."}';
      },
    });
    await connect(h, 'openai');
    providers.failNext('openai', 500, 50);
    const asked = h.answerApprovals('approve');
    await h.runTurn('add six things');
    expect(new Set(opinions(asked))).toEqual(new Set(['fake']));
    expect(own).toBe(asked.length);
  });
});

describe('providers: scheduled tasks', () => {
  it('runs a task that reads files only on a provider that may see them', async () => {
    const h = await start();
    await connect(h, 'openai', true);
    const task = await h.client.call('tasks.save', {
      name: 'Read the door note',
      prompt: 'read file notes/door.md',
      schedule: { kind: 'daily', time: '08:00' },
      capabilities: ['files.read'],
      tier: 'quick',
      enabled: true,
    });
    await h.client.call('tasks.runNow', { id: task.id });
    await h.tick();
    const { runs } = await h.client.call('tasks.runs', { taskId: task.id });
    expect(runs[0]).toMatchObject({ status: 'complete', model: 'fake-quick' });
    expect(runs[0]?.output).toContain('PRIVATE-NOTE-5521');
    expect(providers.requests.filter((request) => request.body !== null)).toEqual([]);

    // With no provider left that may see files, the task says so instead of running.
    await h.client.call('providers.update', { id: 'fake', enabled: false });
    await h.client.call('tasks.runNow', { id: task.id });
    await h.tick();
    const again = (await h.client.call('tasks.runs', { taskId: task.id })).runs[0];
    expect(again).toMatchObject({ status: 'error' });
    expect(again?.output).toContain('No model provider that may see calendar and file content is ready');
  });

  it('runs a task that needs nothing private on the first provider in the order', async () => {
    const h = await start();
    await connect(h, 'openai', true);
    const task = await h.client.call('tasks.save', {
      name: 'Say hello',
      prompt: 'hello from a task',
      schedule: { kind: 'daily', time: '08:00' },
      capabilities: ['todos.read'],
      tier: 'standard',
      enabled: true,
    });
    await h.client.call('tasks.runNow', { id: task.id });
    await h.tick();
    const run = (await h.client.call('tasks.runs', { taskId: task.id })).runs[0];
    expect(run).toMatchObject({ status: 'complete', model: 'gpt-5.5-mini' });
    expect(run?.output).toContain('hello from a task');
  });
});
