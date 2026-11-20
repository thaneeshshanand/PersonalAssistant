import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A local stand-in for the three model providers that are reached with an API
 * key. It speaks each provider's own wire format, closely enough for the
 * libraries that talk to the real ones, and is strict about the key.
 *
 * What it "says" is scripted: by default it asks for a todo when told
 * "add todo <title>", reads a file when told "read file <path>", reads the
 * calendar when told "list events", reports a tool's answer back, and
 * otherwise echoes the request. Asked to grade a request it says "standard",
 * and asked for an opinion on a risky action it finds it in order.
 */

export type Vendor = 'anthropic' | 'openai' | 'google';

export const KEYS: Record<Vendor, string> = {
  anthropic: 'sk-ant-test-0123456789abcdef',
  openai: 'sk-test-0123456789abcdef',
  google: 'AIzaTest0123456789abcdef',
};

export const MODELS: Record<Vendor, string[]> = {
  anthropic: [
    'claude-fable-5-2',
    'claude-opus-5-5',
    'claude-sonnet-5-5',
    'claude-haiku-5-5',
    'claude-opus-4-8',
    'claude-haiku-4-5-20251001',
  ],
  openai: [
    'gpt-5.5',
    'gpt-5.5-mini',
    'gpt-5.5-nano',
    'gpt-5.5-pro',
    'gpt-5.5-2026-03-01',
    'gpt-5',
    'gpt-4o',
    'gpt-image-1',
    'gpt-realtime',
    'text-embedding-3-large',
    'whisper-1',
  ],
  google: [
    'gemini-3-pro',
    'gemini-3-flash',
    'gemini-3-flash-lite',
    'gemini-3.5-pro-preview',
    'gemini-2.5-flash',
    'gemini-3-flash-image',
  ],
};

export interface SeenRequest {
  vendor: Vendor;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
}

/** What the scripted model is told about the request it is answering. */
export interface ScriptedTurn {
  vendor: Vendor;
  model: string;
  /** The newest thing the user said. */
  userText: string;
  /** What tools have answered so far in this turn, oldest first. */
  toolResults: string[];
  toolNames: string[];
  system: string;
}

export type ScriptedReply = { text: string } | { tool: { name: string; input: unknown } };
export type ProviderScript = (turn: ScriptedTurn) => ScriptedReply;

export const defaultProviderScript: ProviderScript = (turn) => {
  if (turn.userText.includes('<proposed_action>')) return { text: '{"verdict":"ok","reason":"Fine by the other provider."}' };
  if (turn.userText.startsWith('<request>')) return { text: 'standard' };
  if (turn.toolResults.length > 0) return { text: `Result: ${turn.toolResults.at(-1)}` };
  const add = turn.userText.match(/^add todo (.+)$/i);
  if (add) return { tool: { name: 'todo_add', input: { title: add[1] } } };
  const read = turn.userText.match(/^read file (\S+)$/i);
  if (read) return { tool: { name: 'file_read', input: { path: read[1] } } };
  if (/^list events$/i.test(turn.userText)) {
    return {
      tool: {
        name: 'calendar_list_events',
        input: { from: new Date().toISOString(), to: new Date(Date.now() + 7 * 86_400_000).toISOString() },
      },
    };
  }
  return { text: `[${turn.vendor}/${turn.model}] ${turn.userText}` };
};

export interface FakeProviders {
  /** Base addresses to hand to the core, one per provider. */
  endpoints: Record<Vendor, string>;
  /** The server's root, from which the three addresses above are derived. */
  url: string;
  requests: SeenRequest[];
  /** The next model request to this provider is answered with this HTTP status instead. */
  failNext(vendor: Vendor, status: number, times?: number): void;
  /** Forgets recorded requests and any failures still waiting to be served. */
  reset(): void;
  script: ProviderScript;
  close(): Promise<void>;
}

export async function startFakeProviders(script: ProviderScript = defaultProviderScript): Promise<FakeProviders> {
  const failures: Record<Vendor, Array<number>> = { anthropic: [], openai: [], google: [] };
  const state: FakeProviders = {
    endpoints: { anthropic: '', openai: '', google: '' },
    url: '',
    requests: [],
    failNext: (vendor, status, times = 1) => {
      for (let count = 0; count < times; count++) failures[vendor].push(status);
    },
    reset: () => {
      state.requests.length = 0;
      for (const vendor of Object.keys(failures) as Vendor[]) failures[vendor].length = 0;
    },
    script,
    close: async () => {},
  };

  const server: Server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const [, vendorName, ...rest] = url.pathname.split('/');
    const vendor = vendorName as Vendor;
    if (!(vendor in KEYS)) return json(response, 404, { error: 'unknown provider' });
    const path = `/${rest.join('/')}`;
    const body = request.method === 'POST' ? await readJson(request) : null;
    state.requests.push({ vendor, path: path + url.search, headers: request.headers, body });

    if (!authorised(vendor, request)) {
      if (vendor === 'google') {
        return json(response, 400, { error: { code: 400, message: 'API key not valid.', status: 'INVALID_ARGUMENT' } });
      }
      if (vendor === 'anthropic') {
        return json(response, 401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
      }
      return json(response, 401, { error: { message: 'Incorrect API key provided.', type: 'invalid_request_error', code: 'invalid_api_key' } });
    }

    if (request.method === 'GET' && path.endsWith('/models')) return json(response, 200, modelList(vendor));

    if (request.method === 'POST') {
      const forced = failures[vendor].shift();
      if (forced !== undefined) return json(response, forced, errorBody(vendor, forced));
      if (vendor === 'openai' && path === '/v1/responses') return openai(response, body);
      if (vendor === 'anthropic' && path === '/v1/messages') return anthropic(response, body);
      const gemini = path.match(/^\/v1beta\/models\/([^/:]+):(streamGenerateContent|generateContent)$/);
      if (vendor === 'google' && gemini) return google(response, body, gemini[1]!, gemini[2] === 'streamGenerateContent');
    }
    json(response, 404, { error: { message: `No such route: ${path}` } });
  }

  // --- OpenAI (Responses API) ---------------------------------------------

  function openai(response: ServerResponse, raw: unknown): void {
    const body = record(raw);
    const input = Array.isArray(body['input']) ? body['input'].map(record) : [];
    const model = String(body['model'] ?? '');
    const turn: ScriptedTurn = {
      vendor: 'openai',
      model,
      userText: lastText(
        input.filter((item) => item['role'] === 'user').map((item) => item['content']),
        'text',
      ),
      toolResults: sinceLastUser(input, (item) => item['role'] === 'user')
        .filter((item) => item['type'] === 'function_call_output')
        .map((item) => stringOf(item['output'])),
      toolNames: (Array.isArray(body['tools']) ? body['tools'] : []).map((item) => String(record(item)['name'])),
      system: typeof body['instructions'] === 'string' ? body['instructions'] : stringOf(input.filter((item) => item['role'] === 'system' || item['role'] === 'developer').map((item) => item['content'])),
    };
    const reply = state.script(turn);
    const base = { id: 'resp_1', object: 'response', created_at: 1_700_000_000, model, output: [] as unknown[] };
    const usage = { input_tokens: 5, output_tokens: 5, total_tokens: 10 };
    const item =
      'text' in reply
        ? { id: 'msg_1', type: 'message', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: reply.text, annotations: [] }] }
        : { id: 'fc_1', type: 'function_call', status: 'completed', call_id: `call_${state.requests.length}`, name: reply.tool.name, arguments: JSON.stringify(reply.tool.input) };

    if (body['stream'] !== true) {
      return json(response, 200, { ...base, status: 'completed', output: [item], usage });
    }
    const events: unknown[] = [{ type: 'response.created', response: { ...base, status: 'in_progress' } }];
    if ('text' in reply) {
      events.push(
        { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
        { type: 'response.content_part.added', item_id: 'msg_1', output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } },
        ...chunks(reply.text).map((delta) => ({ type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, content_index: 0, delta })),
        { type: 'response.output_item.done', output_index: 0, item },
      );
    } else {
      events.push(
        { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', arguments: '' } },
        { type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 0, delta: JSON.stringify(reply.tool.input) },
        { type: 'response.output_item.done', output_index: 0, item },
      );
    }
    events.push({ type: 'response.completed', response: { ...base, status: 'completed', output: [item], usage } });
    sse(response, events.map((event) => ({ event: String(record(event)['type']), data: event })));
  }

  // --- Anthropic (Messages API) -------------------------------------------

  function anthropic(response: ServerResponse, raw: unknown): void {
    const body = record(raw);
    const messages = Array.isArray(body['messages']) ? body['messages'].map(record) : [];
    const model = String(body['model'] ?? '');
    const isToolResult = (message: Record<string, unknown>): boolean =>
      Array.isArray(message['content']) && message['content'].some((part) => record(part)['type'] === 'tool_result');
    const turn: ScriptedTurn = {
      vendor: 'anthropic',
      model,
      userText: lastText(
        messages.filter((message) => message['role'] === 'user' && !isToolResult(message)).map((message) => message['content']),
        'text',
      ),
      toolResults: sinceLastUser(messages, (message) => message['role'] === 'user' && !isToolResult(message))
        .flatMap((message) => (Array.isArray(message['content']) ? message['content'].map(record) : []))
        .filter((part) => part['type'] === 'tool_result')
        .map((part) => stringOf(part['content'])),
      toolNames: (Array.isArray(body['tools']) ? body['tools'] : []).map((item) => String(record(item)['name'])),
      system: stringOf(body['system']),
    };
    const reply = state.script(turn);
    const block =
      'text' in reply
        ? { type: 'text', text: reply.text }
        : { type: 'tool_use', id: `toolu_${state.requests.length}`, name: reply.tool.name, input: reply.tool.input };
    const stopReason = 'text' in reply ? 'end_turn' : 'tool_use';
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model, stop_sequence: null };

    if (body['stream'] !== true) {
      return json(response, 200, { ...message, content: [block], stop_reason: stopReason, usage: { input_tokens: 5, output_tokens: 5 } });
    }
    const events: Array<Record<string, unknown>> = [
      { type: 'message_start', message: { ...message, content: [], stop_reason: null, usage: { input_tokens: 5, output_tokens: 1 } } },
    ];
    if ('text' in reply) {
      events.push(
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        ...chunks(reply.text).map((text) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })),
      );
    } else {
      events.push(
        { type: 'content_block_start', index: 0, content_block: { ...block, input: {} } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(reply.tool.input) } },
      );
    }
    events.push(
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 } },
      { type: 'message_stop' },
    );
    sse(response, events.map((event) => ({ event: String(event['type']), data: event })));
  }

  // --- Gemini (generateContent) -------------------------------------------

  function google(response: ServerResponse, raw: unknown, model: string, streaming: boolean): void {
    const body = record(raw);
    const contents = Array.isArray(body['contents']) ? body['contents'].map(record) : [];
    const parts = (content: Record<string, unknown>): Array<Record<string, unknown>> =>
      Array.isArray(content['parts']) ? content['parts'].map(record) : [];
    const isToolResult = (content: Record<string, unknown>): boolean => parts(content).some((part) => 'functionResponse' in part);
    const spoken = contents.filter((content) => content['role'] === 'user' && !isToolResult(content));
    const turn: ScriptedTurn = {
      vendor: 'google',
      model,
      userText: parts(spoken.at(-1) ?? {})
        .map((part) => (typeof part['text'] === 'string' ? part['text'] : ''))
        .join(''),
      toolResults: sinceLastUser(contents, (content) => content['role'] === 'user' && !isToolResult(content))
        .flatMap(parts)
        .filter((part) => 'functionResponse' in part)
        .map((part) => stringOf(record(part['functionResponse'])['response'])),
      toolNames: (Array.isArray(body['tools']) ? body['tools'] : [])
        .flatMap((item) => {
          const declarations = record(item)['functionDeclarations'];
          return Array.isArray(declarations) ? declarations : [];
        })
        .map((item) => String(record(item)['name'])),
      system: stringOf(body['systemInstruction']),
    };
    const reply = state.script(turn);
    const usageMetadata = { promptTokenCount: 5, candidatesTokenCount: 5, totalTokenCount: 10 };
    const answer = (part: unknown, last: boolean): unknown => ({
      candidates: [{ content: { role: 'model', parts: [part] }, ...(last ? { finishReason: 'STOP' } : {}), index: 0 }],
      ...(last ? { usageMetadata } : {}),
      modelVersion: model,
    });
    if (!('text' in reply)) {
      const call = answer({ functionCall: { name: reply.tool.name, args: reply.tool.input } }, true);
      return streaming ? sse(response, [{ event: null, data: call }]) : json(response, 200, call);
    }
    if (!streaming) return json(response, 200, answer({ text: reply.text }, true));
    const pieces = chunks(reply.text);
    sse(
      response,
      pieces.map((piece, index) => ({ event: null, data: answer({ text: piece }, index === pieces.length - 1) })),
    );
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  state.url = `http://127.0.0.1:${port}`;
  state.endpoints = {
    anthropic: `${state.url}/anthropic/v1`,
    openai: `${state.url}/openai/v1`,
    google: `${state.url}/google/v1beta`,
  };
  state.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return state;
}

function authorised(vendor: Vendor, request: IncomingMessage): boolean {
  if (vendor === 'anthropic') return request.headers['x-api-key'] === KEYS.anthropic && request.headers['anthropic-version'] !== undefined;
  if (vendor === 'google') return request.headers['x-goog-api-key'] === KEYS.google;
  return request.headers['authorization'] === `Bearer ${KEYS.openai}`;
}

function modelList(vendor: Vendor): unknown {
  if (vendor === 'google') {
    return {
      models: [
        ...MODELS.google.map((id) => ({ name: `models/${id}`, displayName: id, supportedGenerationMethods: ['generateContent', 'countTokens'] })),
        { name: 'models/embedding-001', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
      ],
    };
  }
  if (vendor === 'anthropic') {
    return {
      data: MODELS.anthropic.map((id, index) => ({ type: 'model', id, display_name: id, created_at: new Date(Date.UTC(2026, 8 - index, 1)).toISOString() })),
      has_more: false,
      first_id: MODELS.anthropic[0],
      last_id: MODELS.anthropic.at(-1),
    };
  }
  return { object: 'list', data: MODELS.openai.map((id, index) => ({ id, object: 'model', created: 1_780_000_000 - index * 86_400, owned_by: 'openai' })) };
}

function errorBody(vendor: Vendor, status: number): unknown {
  const message = status === 429 ? 'Rate limit reached.' : 'The server had an error.';
  if (vendor === 'anthropic') return { type: 'error', error: { type: status === 429 ? 'rate_limit_error' : 'api_error', message } };
  if (vendor === 'google') return { error: { code: status, message, status: status === 429 ? 'RESOURCE_EXHAUSTED' : 'INTERNAL' } };
  return { error: { message, type: status === 429 ? 'rate_limit_error' : 'server_error', code: null } };
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** Everything after the newest message the user typed. */
function sinceLastUser<T>(items: T[], isUser: (item: T) => boolean): T[] {
  const index = items.findLastIndex(isUser);
  return index === -1 ? [] : items.slice(index + 1);
}

/** The text of the last of several message contents, each a string or a list of parts. */
function lastText(contents: unknown[], key: string): string {
  const content = contents.at(-1);
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => (typeof record(part)[key] === 'string' ? (record(part)[key] as string) : '')).join('');
}

/** Any text found inside a value, however it is wrapped. */
function stringOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(stringOf).join('');
  if (typeof value === 'object' && value !== null) {
    const item = value as Record<string, unknown>;
    for (const key of ['text', 'content', 'value', 'output', 'parts', 'result']) {
      if (key in item) return stringOf(item[key]);
    }
    return JSON.stringify(value);
  }
  return value === undefined || value === null ? '' : String(value);
}

/** Splits text in two, so that a client has to put streamed pieces back together. */
function chunks(text: string): string[] {
  const middle = Math.ceil(text.length / 2);
  return [text.slice(0, middle), text.slice(middle)].filter((piece) => piece.length > 0);
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

function sse(response: ServerResponse, events: Array<{ event: string | null; data: unknown }>): void {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const { event, data } of events) {
    response.write(`${event === null ? '' : `event: ${event}\n`}data: ${JSON.stringify(data)}\n\n`);
  }
  response.end();
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    return null;
  }
}
