import { simulateReadableStream, type LanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { EngineEvent, EngineTool, EngineTurnInput } from '../src/engines/engine';
import { NativeEngine } from '../src/engines/native';
import { listModels, pinnedFetch, proposeRouting, ProviderProblem, type ApiVendor } from '../src/engines/vendors';
import { createBirthdayTools } from '../src/tools/birthdays';
import { createCalendarTools } from '../src/tools/calendar';
import { createFileTools } from '../src/tools/files';
import { createMemoryTools } from '../src/tools/memory';
import { createReminderTools } from '../src/tools/reminders';
import { createNoteTools } from '../src/tools/notes';
import { createTodoTools } from '../src/tools/todos';
import { KEYS, MODELS, startFakeProviders, type FakeProviders } from './fake-providers';

const VENDOR_LIST: ApiVendor[] = ['anthropic', 'openai', 'google'];

const TODO_ADD: EngineTool = {
  name: 'todo_add',
  description: 'Add a todo.',
  input: z.strictObject({ title: z.string().min(1).describe('What to do'), due: z.string().optional() }),
  readOnly: false,
};

interface Ran {
  events: EngineEvent[];
  text: string;
  calls: Array<{ name: string; input: unknown }>;
  finished: Extract<EngineEvent, { type: 'finished' }>;
}

/** Runs one turn and collects what came out of it. */
async function run(
  engine: NativeEngine,
  overrides: Partial<EngineTurnInput> & { answer?: (name: string, input: unknown) => { ok: boolean; content: string } } = {},
): Promise<Ran> {
  const calls: Ran['calls'] = [];
  const { answer, ...rest } = overrides;
  const events: EngineEvent[] = [];
  for await (const event of engine.runTurn({
    systemPrompt: 'You are a test assistant.',
    history: [],
    userMessage: 'hello',
    model: 'test-model',
    effort: 'medium',
    tools: [TODO_ADD],
    executeTool: async (name, input) => {
      calls.push({ name, input });
      return answer?.(name, input) ?? { ok: true, content: '{"id":"t1"}' };
    },
    signal: new AbortController().signal,
    ...rest,
  })) {
    events.push(event);
  }
  const finished = events.at(-1);
  if (finished?.type !== 'finished') throw new Error('The turn did not report how it ended.');
  return {
    events,
    calls,
    finished,
    text: events.map((event) => (event.type === 'text_delta' ? event.text : '')).join(''),
  };
}

const USAGE = {
  inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};
const finish = (reason: 'stop' | 'tool-calls' | 'content-filter') => ({
  type: 'finish' as const,
  finishReason: { unified: reason, raw: undefined },
  usage: USAGE,
});
const text = (id: string, value: string) => [
  { type: 'text-start' as const, id },
  { type: 'text-delta' as const, id, delta: value },
  { type: 'text-end' as const, id },
];

/** An engine whose model replays one list of chunks per model call. */
function scripted(steps: Array<unknown[] | Error>): { engine: NativeEngine; seen: unknown[]; errors: unknown[] } {
  const seen: unknown[] = [];
  const errors: unknown[] = [];
  let index = 0;
  const model = new MockLanguageModelV4({
    doStream: async (options) => {
      seen.push(options);
      const step = steps[Math.min(index, steps.length - 1)]!;
      index += 1;
      if (step instanceof Error) throw step;
      return { stream: simulateReadableStream({ chunks: step as never[] }) };
    },
  });
  const engine = new NativeEngine({
    id: 'openai',
    vendor: 'openai',
    resolveKey: async () => null,
    onInternalError: (error) => errors.push(error),
    createModel: () => model as unknown as LanguageModel,
  });
  return { engine, seen, errors };
}

describe('native engine: the loop', () => {
  it('streams text and reports the model that answered', async () => {
    const { engine } = scripted([
      [{ type: 'response-metadata', modelId: 'test-model-2026-01-01' }, ...text('a', 'Hello '), ...text('b', 'there.'), finish('stop')],
    ]);
    const ran = await run(engine);
    expect(ran.text).toBe('Hello \n\nthere.');
    expect(ran.finished).toEqual({ type: 'finished', reason: 'completed' });
    expect(ran.events.filter((event) => event.type === 'model_resolved').map((event) => event.model)).toEqual([
      'test-model',
      'test-model-2026-01-01',
    ]);
  });

  it('hands every tool request to the caller as the model wrote it, and the answer back to the model', async () => {
    const { engine, seen } = scripted([
      [
        // An extra field the tool does not know: checking that is the gateway's job, not this layer's.
        { type: 'tool-call', toolCallId: 'c1', toolName: 'todo_add', input: '{"title":"milk","colour":"red"}' },
        finish('tool-calls'),
      ],
      [...text('a', 'Added.'), finish('stop')],
    ]);
    const ran = await run(engine, { answer: () => ({ ok: false, content: 'Not done. The user declined.' }) });
    expect(ran.calls).toEqual([{ name: 'todo_add', input: { title: 'milk', colour: 'red' } }]);
    expect(ran.text).toBe('Added.');
    const second = seen[1] as { prompt: Array<{ role: string; content: unknown }> };
    expect(second.prompt.at(-1)).toMatchObject({
      role: 'tool',
      content: [{ type: 'tool-result', toolName: 'todo_add', output: { type: 'error-text', value: 'Not done. The user declined.' } }],
    });
  });

  it('offers the model our tools only, with the effort and conversation it was given', async () => {
    const { engine, seen } = scripted([[...text('a', 'ok'), finish('stop')]]);
    await run(engine, {
      effort: 'xhigh',
      history: [
        { role: 'user', text: 'earlier question' },
        { role: 'assistant', text: 'earlier answer' },
      ],
      userMessage: 'and now?',
    });
    const first = seen[0] as {
      tools: Array<{ type: string; name: string; inputSchema: { properties: Record<string, unknown>; required: string[] } }>;
      reasoning: string;
      prompt: Array<{ role: string; content: unknown }>;
    };
    expect(first.tools.map((tool) => `${tool.type}:${tool.name}`)).toEqual(['function:todo_add']);
    expect(first.tools[0]!.inputSchema.required).toEqual(['title']);
    expect(Object.keys(first.tools[0]!.inputSchema.properties)).toEqual(['title', 'due']);
    expect(first.reasoning).toBe('xhigh');
    expect(first.prompt.map((message) => message.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(first.prompt[0]!.content).toBe('You are a test assistant.');
  });

  it('reports a request for an unknown tool, or unreadable arguments, so that it reaches the log', async () => {
    const { engine } = scripted([
      [
        { type: 'tool-call', toolCallId: 'c1', toolName: 'shell_run', input: '{"command":"rm -rf ~"}' },
        { type: 'tool-call', toolCallId: 'c2', toolName: 'todo_add', input: '{not json' },
        finish('tool-calls'),
      ],
      [...text('a', 'I cannot do that.'), finish('stop')],
    ]);
    const ran = await run(engine, { answer: () => ({ ok: false, content: 'That tool does not exist.' }) });
    expect(ran.calls).toEqual([
      { name: 'shell_run', input: { command: 'rm -rf ~' } },
      { name: 'todo_add', input: '{not json' },
    ]);
    expect(ran.finished.reason).toBe('completed');
  });

  it('runs tool requests one at a time, in order', async () => {
    const { engine } = scripted([
      [
        { type: 'tool-call', toolCallId: 'c1', toolName: 'todo_add', input: '{"title":"one"}' },
        { type: 'tool-call', toolCallId: 'c2', toolName: 'todo_add', input: '{"title":"two"}' },
        finish('tool-calls'),
      ],
      [...text('a', 'Both added.'), finish('stop')],
    ]);
    let running = 0;
    let overlapped = false;
    const order: string[] = [];
    const events: EngineEvent[] = [];
    for await (const event of engine.runTurn({
      systemPrompt: '',
      history: [],
      userMessage: 'add two',
      model: 'test-model',
      effort: 'low',
      tools: [TODO_ADD],
      executeTool: async (_name, input) => {
        running += 1;
        if (running > 1) overlapped = true;
        order.push((input as { title: string }).title);
        await new Promise((resolve) => setTimeout(resolve, 15));
        running -= 1;
        return { ok: true, content: 'ok' };
      },
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }
    expect(order).toEqual(['one', 'two']);
    expect(overlapped).toBe(false);
  });

  it('stops when the model keeps asking for tools', async () => {
    const { engine } = scripted([
      [{ type: 'tool-call', toolCallId: 'c', toolName: 'todo_add', input: '{"title":"again"}' }, finish('tool-calls')],
    ]);
    const ran = await run(engine);
    expect(ran.finished).toEqual({ type: 'finished', reason: 'turn_limit' });
    expect(ran.calls).toHaveLength(16);
  });

  it('stops when cancelled while a tool is waiting', async () => {
    const { engine } = scripted([
      [{ type: 'tool-call', toolCallId: 'c', toolName: 'todo_add', input: '{"title":"wait"}' }, finish('tool-calls')],
      [...text('a', 'never said'), finish('stop')],
    ]);
    const controller = new AbortController();
    const events: EngineEvent[] = [];
    for await (const event of engine.runTurn({
      systemPrompt: '',
      history: [],
      userMessage: 'add',
      model: 'test-model',
      effort: 'low',
      tools: [TODO_ADD],
      executeTool: async () => {
        controller.abort();
        return { ok: false, content: 'cancelled' };
      },
      signal: controller.signal,
    })) {
      events.push(event);
    }
    expect(events.at(-1)).toEqual({ type: 'finished', reason: 'cancelled' });
    expect(events.some((event) => event.type === 'text_delta')).toBe(false);
  });

  it('says so when no key has been saved', async () => {
    const engine = new NativeEngine({ id: 'google', vendor: 'google', resolveKey: async () => null, onInternalError: () => {} });
    const ran = await run(engine);
    expect(ran.finished).toEqual({ type: 'finished', reason: 'error', error: 'No Gemini key is saved. Add one in Settings.' });
    await expect(
      engine.complete({ systemPrompt: '', prompt: 'x', model: 'm', effort: 'low', signal: new AbortController().signal }),
    ).rejects.toThrow('No Gemini key is saved.');
  });

  it('reports a failed request without repeating what was sent', async () => {
    const { engine, errors } = scripted([new Error('boom: sk-secret-in-a-message')]);
    const ran = await run(engine);
    expect(ran.finished).toEqual({ type: 'finished', reason: 'error', error: 'The model request failed.' });
    expect(errors).toHaveLength(1);
  });
});

describe('native engine: on the wire', () => {
  let providers: FakeProviders;
  const saved = { ...process.env };

  beforeAll(async () => {
    providers = await startFakeProviders();
  });
  afterAll(async () => {
    await providers.close();
  });
  afterEach(() => {
    providers.reset();
    process.env = { ...saved };
    vi.restoreAllMocks();
  });

  const engineFor = (vendor: ApiVendor, key: string | null = KEYS[vendor], errors: unknown[] = []): NativeEngine =>
    new NativeEngine({
      id: vendor,
      vendor,
      baseUrl: providers.endpoints[vendor],
      resolveKey: async () => key,
      // No waiting between tries here; the retry itself is the SDK's business.
      maxRetries: 0,
      onInternalError: (error) => errors.push(error),
    });

  it.each(VENDOR_LIST)('%s: answers in text, piece by piece', async (vendor) => {
    const ran = await run(engineFor(vendor), { userMessage: 'good morning', model: MODELS[vendor][1]! });
    expect(ran.finished).toEqual({ type: 'finished', reason: 'completed' });
    expect(ran.text).toBe(`[${vendor}/${MODELS[vendor][1]}] good morning`);
    expect(ran.events.filter((event) => event.type === 'text_delta').length).toBeGreaterThan(1);
  });

  it.each(VENDOR_LIST)('%s: asks for a tool, is told the answer and carries on', async (vendor) => {
    const ran = await run(engineFor(vendor), {
      userMessage: 'add todo buy milk',
      model: MODELS[vendor][1]!,
      answer: () => ({ ok: true, content: '{"id":"t1","title":"buy milk"}' }),
    });
    expect(ran.calls).toEqual([{ name: 'todo_add', input: { title: 'buy milk' } }]);
    expect(ran.text).toBe('Result: {"id":"t1","title":"buy milk"}');
    expect(ran.finished.reason).toBe('completed');

    const modelRequests = providers.requests.filter((request) => request.body !== null);
    expect(modelRequests).toHaveLength(2);
    // The model is told about our tool and no other, and nothing built into the provider is switched on.
    const sent = JSON.stringify(modelRequests[0]!.body);
    expect(sent).toContain('todo_add');
    expect(sent).toContain('You are a test assistant.');
    expect(sent).not.toMatch(/web_search|code_interpreter|code_execution|googleSearch|computer_use|file_search/);
  });

  it.each(VENDOR_LIST)('%s: passes the answer of a refused tool back as a failure', async (vendor) => {
    const ran = await run(engineFor(vendor), {
      userMessage: 'add todo x',
      model: MODELS[vendor][1]!,
      answer: () => ({ ok: false, content: 'Not done. The user declined this action.' }),
    });
    // Each provider wraps a failure in its own way; the words reach the model either way.
    expect(ran.text).toContain('Not done. The user declined this action.');
    expect(ran.finished.reason).toBe('completed');
  });

  it.each(VENDOR_LIST)('%s: sends the key in a header and never in the address', async (vendor) => {
    await run(engineFor(vendor), { model: MODELS[vendor][1]! });
    const request = providers.requests.at(-1)!;
    expect(request.vendor).toBe(vendor);
    expect(request.path).not.toContain(KEYS[vendor]);
    expect(JSON.stringify(request.body)).not.toContain(KEYS[vendor]);
    expect(JSON.stringify(request.headers)).toContain(KEYS[vendor]);
  });

  it('openai: asks for nothing to be kept on the server', async () => {
    await run(engineFor('openai'), { model: 'gpt-5.5', effort: 'high' });
    const body = providers.requests.at(-1)!.body as { store?: boolean; reasoning?: { effort?: string } };
    expect(body.store).toBe(false);
    expect(body.reasoning?.effort).toBe('high');
  });

  it.each(VENDOR_LIST)('%s: a rejected key is explained, and the key is not written to the log', async (vendor) => {
    const errors: unknown[] = [];
    const ran = await run(engineFor(vendor, 'sk-wrong-key-00000000', errors), { model: MODELS[vendor][1]! });
    expect(ran.finished.reason).toBe('error');
    if (vendor !== 'google') expect(ran.finished.error).toMatch(/did not accept the API key/);
    expect(JSON.stringify(errors.map((error) => (error as Error).message))).not.toContain('sk-wrong-key');
    expect(errors.every((error) => !('requestBodyValues' in (error as object)))).toBe(true);
  });

  it.each([
    ['openai', 429, /not taking more requests/],
    ['anthropic', 500, /having problems/],
  ] as const)('%s: explains a %i', async (vendor, status, message) => {
    providers.failNext(vendor, status);
    const ran = await run(engineFor(vendor), { model: MODELS[vendor][1]! });
    expect(ran.finished.reason).toBe('error');
    expect(ran.finished.error).toMatch(message);
  });

  it.each(VENDOR_LIST)('%s: ignores addresses and keys left in the environment', async (vendor) => {
    process.env['OPENAI_BASE_URL'] = 'http://127.0.0.1:9/elsewhere';
    process.env['ANTHROPIC_BASE_URL'] = 'http://127.0.0.1:9/elsewhere';
    process.env['OPENAI_API_KEY'] = 'sk-from-the-environment';
    process.env['ANTHROPIC_API_KEY'] = 'sk-from-the-environment';
    process.env['GOOGLE_GENERATIVE_AI_API_KEY'] = 'sk-from-the-environment';
    const ran = await run(engineFor(vendor), { model: MODELS[vendor][1]! });
    expect(ran.finished.reason).toBe('completed');
    expect(JSON.stringify(providers.requests.map((request) => request.headers))).not.toContain('sk-from-the-environment');

    // With no saved key the environment's key is not used either.
    const without = await run(engineFor(vendor, null), { model: MODELS[vendor][1]! });
    expect(without.finished.reason).toBe('error');
  });

  it.each(VENDOR_LIST)('%s: answers a one-off question', async (vendor) => {
    const answer = await engineFor(vendor).complete({
      systemPrompt: 'Grade the request.',
      prompt: 'standard',
      model: MODELS[vendor][1]!,
      effort: 'low',
      signal: new AbortController().signal,
    });
    expect(answer).toBe(`[${vendor}/${MODELS[vendor][1]}] standard`);
  });
});

describe('native engine: the real tools', () => {
  let providers: FakeProviders;
  beforeAll(async () => {
    providers = await startFakeProviders();
  });
  afterAll(async () => {
    await providers.close();
  });

  // Only the names, descriptions and input shapes are used here, so the tools are built over nothing.
  const nothing = {} as never;
  const tools: EngineTool[] = [
    ...createTodoTools(nothing, nothing),
    ...createNoteTools(nothing, () => {}),
    ...createReminderTools(nothing),
    ...createBirthdayTools(nothing),
    ...createFileTools({ files: nothing, folders: nothing, picker: nothing, home: '/', onFoldersChanged: () => {} }),
    ...createMemoryTools(nothing),
    ...createCalendarTools({ account: nothing, calendar: nothing, onChanged: () => {} }),
  ].map((definition) => ({
    name: definition.name,
    description: definition.description,
    input: definition.input,
    readOnly: definition.effect === 'read',
  }));

  /** The tool definitions as one provider was sent them: name and the names of the inputs. */
  function received(vendor: ApiVendor, body: unknown): Record<string, string[]> {
    const top = body as Record<string, unknown>;
    const declared: Array<Record<string, unknown>> =
      vendor === 'google'
        ? (top['tools'] as Array<{ functionDeclarations: Array<Record<string, unknown>> }>).flatMap((item) => item.functionDeclarations)
        : (top['tools'] as Array<Record<string, unknown>>);
    return Object.fromEntries(
      declared.map((item) => {
        const schema = (item['parameters'] ?? item['input_schema'] ?? item['parametersJsonSchema'] ?? {}) as {
          properties?: Record<string, unknown>;
        };
        return [String(item['name']), Object.keys(schema.properties ?? {}).sort()];
      }),
    );
  }

  it.each(VENDOR_LIST)('%s: is told about every tool, with every input', async (vendor) => {
    const engine = new NativeEngine({
      id: vendor,
      vendor,
      baseUrl: providers.endpoints[vendor],
      resolveKey: async () => KEYS[vendor],
      maxRetries: 0,
      onInternalError: () => {},
    });
    providers.reset();
    const ran = await run(engine, { tools, model: MODELS[vendor][1]! });
    expect(ran.finished).toEqual({ type: 'finished', reason: 'completed' });

    const expected = Object.fromEntries(
      tools.map((definition) => [definition.name, Object.keys(definition.input.shape).sort()]),
    );
    expect(Object.keys(expected).length).toBeGreaterThan(25);
    const sent = providers.requests.at(-1)!.body;
    expect(received(vendor, sent)).toEqual(expected);
    // The long text patterns stay with the gateway; the model is given the plain description.
    expect(JSON.stringify(sent)).not.toContain('"pattern"');
    expect(JSON.stringify(sent)).toContain('Either a calendar date (YYYY-MM-DD)');
  });

  it('keeps an input that happens to be called "pattern"', async () => {
    const { engine, seen } = scripted([[...text('a', 'ok'), finish('stop')]]);
    await run(engine, {
      tools: [
        {
          name: 'search',
          description: 'Search.',
          input: z.strictObject({ pattern: z.string().regex(/^[a-z]+$/), when: z.iso.date() }),
          readOnly: true,
        },
      ],
    });
    const schema = (seen[0] as { tools: Array<{ inputSchema: { properties: Record<string, Record<string, unknown>> } }> }).tools[0]!
      .inputSchema;
    expect(Object.keys(schema.properties)).toEqual(['pattern', 'when']);
    expect(schema.properties['pattern']).toEqual({ type: 'string' });
    expect(schema.properties['when']).toEqual({ type: 'string', format: 'date' });
  });
});

describe('providers: reading the model list', () => {
  let providers: FakeProviders;
  beforeAll(async () => {
    providers = await startFakeProviders();
  });
  afterAll(async () => {
    await providers.close();
  });

  it.each(VENDOR_LIST)('%s: lists the models a key can use', async (vendor) => {
    const models = await listModels({ vendor, baseUrl: providers.endpoints[vendor], key: KEYS[vendor], fetch });
    expect(models.map((model) => model.id)).toEqual(MODELS[vendor]);
  });

  it.each(VENDOR_LIST)('%s: says when the key is not accepted', async (vendor) => {
    const attempt = listModels({ vendor, baseUrl: providers.endpoints[vendor], key: 'not-the-key', fetch });
    await expect(attempt).rejects.toBeInstanceOf(ProviderProblem);
    await expect(attempt).rejects.toMatchObject({ kind: 'key' });
  });

  it('says when the provider cannot be reached', async () => {
    const attempt = listModels({ vendor: 'openai', baseUrl: 'http://127.0.0.1:9/v1', key: 'k', fetch });
    await expect(attempt).rejects.toMatchObject({ kind: 'unreachable' });
  });

  it('follows pages and drops names that are not plain', async () => {
    const pages = [
      { data: [{ id: 'claude-opus-5-5' }, { id: '<script>alert(1)</script>' }, { id: 7 }], has_more: true, last_id: 'claude-opus-5-5' },
      { data: [{ id: 'claude-haiku-5-5' }, { id: 'claude-opus-5-5' }], has_more: false },
    ];
    const asked: string[] = [];
    const paged: typeof fetch = async (input) => {
      asked.push(String(input));
      return new Response(JSON.stringify(pages[asked.length - 1]), { status: 200 });
    };
    const models = await listModels({ vendor: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', key: 'k', fetch: paged });
    expect(models.map((model) => model.id)).toEqual(['claude-opus-5-5', 'claude-haiku-5-5']);
    expect(asked[1]).toContain('after_id=claude-opus-5-5');
  });

  it('refuses to follow a redirect or to talk to another address', async () => {
    let seenRedirect: string | undefined;
    const inner: typeof fetch = async (_input, init) => {
      seenRedirect = init?.redirect;
      return new Response('{}');
    };
    const pinned = pinnedFetch('https://api.openai.com/v1', inner);
    await pinned('https://api.openai.com/v1/models');
    expect(seenRedirect).toBe('error');
    await expect(pinned('https://api.openai.com.evil.example/v1/models')).rejects.toThrow('unexpected address');
    await expect(pinned('https://api.openai.com/v2/models')).rejects.toThrow('unexpected address');
    await expect(pinned('http://api.openai.com/v1/models')).rejects.toThrow('unexpected address');
  });
});

describe('providers: suggesting a model for each level', () => {
  const ids = (list: string[]) => list.map((id) => ({ id, created: null }));

  it('anthropic: small, middle and large by family, newest generation first', () => {
    expect(proposeRouting('anthropic', ids(MODELS.anthropic))).toEqual({
      quick: { model: 'claude-haiku-5-5', effort: 'low' },
      standard: { model: 'claude-sonnet-5-5', effort: 'medium' },
      complex: { model: 'claude-opus-5-5', effort: 'high' },
      deep: { model: 'claude-fable-5-2', effort: 'xhigh' },
    });
    // Without a model above the large one, the deepest level uses the large one.
    expect(proposeRouting('anthropic', ids(['claude-opus-4-8', 'claude-opus-5-5', 'claude-haiku-4-5-20251001'])).deep).toEqual({
      model: 'claude-opus-5-5',
      effort: 'xhigh',
    });
    // A plain name is preferred to a dated one of the same generation.
    expect(proposeRouting('anthropic', ids(['claude-haiku-5-5-20260101', 'claude-haiku-5-5'])).quick?.model).toBe('claude-haiku-5-5');
  });

  it('openai: ignores models that are not for conversation', () => {
    expect(proposeRouting('openai', ids(MODELS.openai))).toEqual({
      quick: { model: 'gpt-5.5-nano', effort: 'low' },
      standard: { model: 'gpt-5.5-mini', effort: 'medium' },
      complex: { model: 'gpt-5.5', effort: 'high' },
      deep: { model: 'gpt-5.5', effort: 'xhigh' },
    });
    expect(proposeRouting('openai', ids(['gpt-6', 'gpt-5.5', 'gpt-5.5-mini']))).toMatchObject({
      quick: { model: 'gpt-5.5-mini' },
      complex: { model: 'gpt-6' },
    });
  });

  it('gemini: prefers a finished model to a preview', () => {
    expect(proposeRouting('google', ids(MODELS.google))).toEqual({
      quick: { model: 'gemini-3-flash-lite', effort: 'low' },
      standard: { model: 'gemini-3-flash', effort: 'medium' },
      complex: { model: 'gemini-3-pro', effort: 'high' },
      deep: { model: 'gemini-3-pro', effort: 'xhigh' },
    });
    expect(proposeRouting('google', ids(['gemini-4-pro-preview', 'gemini-4-flash-preview'])).complex?.model).toBe('gemini-4-pro-preview');
  });

  it('proposes nothing when no name is recognised', () => {
    expect(proposeRouting('openai', ids(['o9-experimental', 'text-embedding-3-large']))).toEqual({});
    expect(proposeRouting('google', [])).toEqual({});
  });
});
