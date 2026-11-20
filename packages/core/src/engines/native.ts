import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogle } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import {
  APICallError,
  generateText,
  isStepCount,
  jsonSchema,
  RetryError,
  streamText,
  tool,
  zodSchema,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
} from 'ai';
import type { AgentEngine, CompletionInput, EngineEvent, EngineTurnInput } from './engine';
import { pinnedFetch, VENDORS, type ApiVendor, type Fetch } from './vendors';

const MAX_MODEL_ROUNDS = 16;
/** A model may think for a long while before its first word, but not for ever. */
const FIRST_OUTPUT_TIMEOUT_MS = 10 * 60_000;
const STALLED_OUTPUT_TIMEOUT_MS = 5 * 60_000;

export interface NativeEngineOptions {
  /** The provider id this engine is registered under. */
  id: string;
  vendor: ApiVendor;
  /** Where the provider is. Tests point this at a stand-in. */
  baseUrl?: string | undefined;
  /** The stored API key, or null when none has been saved. */
  resolveKey(): Promise<string | null>;
  fetch?: Fetch | undefined;
  /** How often a request that fails at the start is tried again. Defaults to twice. */
  maxRetries?: number | undefined;
  onInternalError(error: unknown, context: string): void;
  /** Tests substitute a scripted model for the real one. */
  createModel?: ((modelId: string) => LanguageModel) | undefined;
}

/**
 * Runs turns on a provider reached with an API key: Anthropic, OpenAI or
 * Gemini. The provider's wire format is handled by the AI SDK; this class
 * decides what the model is given and what happens with what it asks for.
 *
 * The model is offered our tools and nothing else. No tool built into a
 * provider (web search, code execution and the like) is ever enabled. What
 * the model asks for is passed to `executeTool` exactly as it wrote it, so the
 * gateway is the one place that checks it, and a request the SDK itself
 * could not make sense of is still reported there for the log.
 */
export class NativeEngine implements AgentEngine {
  readonly id: string;
  /** Which models suit each tier is read from the provider once a key is saved. */
  readonly defaultRouting = null;
  readonly #options: NativeEngineOptions;
  readonly #name: string;
  readonly #baseUrl: string;

  constructor(options: NativeEngineOptions) {
    this.id = options.id;
    this.#options = options;
    this.#name = VENDORS[options.vendor].name;
    this.#baseUrl = (options.baseUrl ?? VENDORS[options.vendor].baseUrl).replace(/\/$/, '');
  }

  async *runTurn(input: EngineTurnInput): AsyncIterable<EngineEvent> {
    let finished: EngineEvent | null = null;
    let wroteText = false;
    let reportedModel: string | null = null;
    let failure: unknown = null;
    let lastStepReason: string | null = null;

    try {
      const model = await this.#model(input.model);
      if (model === null) {
        yield { type: 'finished', reason: 'error', error: `No ${this.#name} key is saved. Add one in Settings.` };
        return;
      }
      yield { type: 'model_resolved', model: input.model };

      const tools: ToolSet = {};
      for (const definition of input.tools) {
        // The schema is sent to the model but not enforced here: validation
        // belongs to the gateway, which also records what it refuses.
        const described = zodSchema(definition.input);
        tools[definition.name] = tool({
          description: definition.description,
          inputSchema: jsonSchema(async () => forModel(await described.jsonSchema)),
          execute: async (args: unknown) => input.executeTool(definition.name, args),
          toModelOutput: ({ output }) => {
            const result = output as { ok: boolean; content: string };
            return { type: result.ok ? 'text' : 'error-text', value: result.content };
          },
        });
      }

      const messages: ModelMessage[] = [
        ...input.history.map((message): ModelMessage => ({ role: message.role, content: message.text })),
        { role: 'user', content: input.userMessage },
      ];

      const result = streamText({
        model,
        instructions: input.systemPrompt,
        messages,
        tools,
        // One at a time, in the order asked for, so that approvals arrive one
        // by one and each call sees what the one before it did.
        toolCallConcurrency: 1,
        stopWhen: isStepCount(MAX_MODEL_ROUNDS),
        reasoning: input.effort,
        abortSignal: input.signal,
        maxRetries: this.#options.maxRetries ?? 2,
        timeout: { firstChunkMs: FIRST_OUTPUT_TIMEOUT_MS, chunkMs: STALLED_OUTPUT_TIMEOUT_MS },
        providerOptions: PROVIDER_OPTIONS[this.#options.vendor],
        // Nothing about a turn is reported anywhere but to the provider itself.
        telemetry: { isEnabled: false },
        onError: () => {},
      });

      for await (const part of result.stream) {
        if (part.type === 'text-start') {
          // Text before and after a tool call arrives as separate blocks.
          if (wroteText) yield { type: 'text_delta', text: '\n\n' };
        } else if (part.type === 'text-delta') {
          if (part.text.length > 0) {
            wroteText = true;
            yield { type: 'text_delta', text: part.text };
          }
        } else if (part.type === 'tool-call') {
          if (part.invalid === true) {
            // The SDK could not match this to a tool or read its arguments and
            // has already told the model so. The gateway is told too, so the
            // attempt appears in the log like any other refused call.
            await input.executeTool(part.toolName, part.input).catch(() => {});
          }
        } else if (part.type === 'finish-step') {
          lastStepReason = part.finishReason;
          const answeredBy = part.response.modelId;
          if (typeof answeredBy === 'string' && answeredBy !== '' && answeredBy !== reportedModel) {
            reportedModel = answeredBy;
            if (answeredBy !== input.model) yield { type: 'model_resolved', model: answeredBy };
          }
        } else if (part.type === 'error') {
          failure = part.error;
        }
      }
    } catch (error) {
      failure = error;
    }

    if (input.signal.aborted) {
      finished = { type: 'finished', reason: 'cancelled' };
    } else if (failure !== null) {
      this.#options.onInternalError(redacted(failure), `${this.#name} engine failed`);
      finished = { type: 'finished', reason: 'error', error: this.#describe(failure, input.model) };
    } else if (lastStepReason === 'tool-calls') {
      // The model was still asking for tools when the step allowance ran out.
      finished = { type: 'finished', reason: 'turn_limit' };
    } else if (lastStepReason === 'content-filter') {
      finished = { type: 'finished', reason: 'error', error: `${this.#name} declined to answer this.` };
    }
    yield finished ?? { type: 'finished', reason: 'completed' };
  }

  /** One question, one text answer, with no tools of any kind available. */
  async complete(input: CompletionInput): Promise<string> {
    const model = await this.#model(input.model);
    if (model === null) throw new Error(`No ${this.#name} key is saved.`);
    try {
      const result = await generateText({
        model,
        instructions: input.systemPrompt,
        prompt: input.prompt,
        reasoning: input.effort,
        abortSignal: input.signal,
        maxRetries: Math.min(this.#options.maxRetries ?? 1, 1),
        providerOptions: PROVIDER_OPTIONS[this.#options.vendor],
        telemetry: { isEnabled: false },
      });
      return result.text;
    } catch (error) {
      throw redacted(error);
    }
  }

  async #model(modelId: string): Promise<LanguageModel | null> {
    if (this.#options.createModel) return this.#options.createModel(modelId);
    const apiKey = await this.#options.resolveKey();
    if (!apiKey) return null;
    // The address and the key are always given outright. Left out, the
    // provider libraries would take them from environment variables.
    const settings = {
      apiKey,
      baseURL: this.#baseUrl,
      fetch: pinnedFetch(this.#baseUrl, this.#options.fetch ?? fetch),
    };
    if (this.#options.vendor === 'anthropic') return createAnthropic(settings)(modelId);
    if (this.#options.vendor === 'google') return createGoogle(settings)(modelId);
    return createOpenAI(settings)(modelId);
  }

  /** A sentence about a failure that is safe to show and says what to do about it. */
  #describe(error: unknown, modelId: string): string {
    const name = this.#name;
    const cause = RetryError.isInstance(error) ? error.lastError : error;
    if (APICallError.isInstance(cause)) {
      const status = cause.statusCode ?? 0;
      if (status === 401 || status === 403) return `${name} did not accept the API key. Check it in Settings.`;
      if (status === 404) return `${name} does not offer a model called "${modelId}". Choose another in Settings.`;
      if (status === 429) return `${name} is not taking more requests right now: the rate limit or the account's credit has run out.`;
      if (status >= 500) return `${name} is having problems right now.`;
      if (status === 400) return `${name} rejected the request: ${clip(cause.message, 200)}`;
    }
    if (cause instanceof Error && /fetch failed|network|ECONN|ENOTFOUND|unexpected address/i.test(`${cause.message} ${String(cause.cause ?? '')}`)) {
      return `${name} could not be reached.`;
    }
    return 'The model request failed.';
  }
}

/**
 * The description of a tool's input as a model is shown it. The exact text
 * patterns (for a date, say) are left out: they are long, providers differ in
 * which they accept, and a model follows the plain-words description and the
 * format name anyway. The gateway still checks every input against the full rules.
 */
function forModel<T>(schema: T): T {
  const visit = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(visit);
    if (typeof node !== 'object' || node === null) return node;
    const copy: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === 'pattern' || key === '$schema') continue;
      // The names under "properties" are the tool's own inputs, not schema words.
      copy[key] =
        key === 'properties' && typeof value === 'object' && value !== null
          ? Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, child]) => [name, visit(child)]))
          : visit(value);
    }
    return copy;
  };
  return visit(schema) as T;
}

/**
 * Settings sent with every request. OpenAI keeps a copy of each response for
 * later retrieval unless told otherwise; nothing here needs that.
 */
const PROVIDER_OPTIONS: Record<ApiVendor, Record<string, Record<string, boolean>> | undefined> = {
  anthropic: undefined,
  google: undefined,
  openai: { openai: { store: false } },
};

/**
 * What is safe to write to the console about a failed request: the kind of
 * error, its status and its message, never the request that was sent, whose
 * headers carry the key and whose body carries the conversation.
 */
function redacted(error: unknown): Error {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (APICallError.isInstance(cause)) {
    return new Error(`${cause.name} ${cause.statusCode ?? ''}: ${clip(cause.message, 300)}`.trim());
  }
  return new Error(cause instanceof Error ? `${cause.name}: ${clip(cause.message, 300)}` : 'Unknown error');
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}
