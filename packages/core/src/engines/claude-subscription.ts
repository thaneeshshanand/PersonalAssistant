import { mkdirSync } from 'node:fs';
import { createSdkMcpServer, query, tool, type Options } from '@anthropic-ai/claude-agent-sdk';
import type { Effort, RoutingTable } from '@assistant/protocol';
import type { AgentEngine, CompletionInput, EngineEvent, EngineTurnInput } from './engine';

const SERVER_NAME = 'assistant';
const TOOL_PREFIX = `mcp__${SERVER_NAME}__`;
const MAX_MODEL_ROUNDS = 16;
// Tool calls can wait on the user's approval, so they may take minutes.
const TOOL_TIMEOUT_MS = 10 * 60 * 1000;

/** How the Claude Code process authenticates. */
export type ClaudeAuth =
  /** The Claude login already present on this machine. */
  | { kind: 'existing-login' }
  /**
   * A token from `claude setup-token`, which can only make model requests,
   * used with a config directory that belongs to this app alone.
   */
  | { kind: 'token'; token: string; configDir: string };

export interface ClaudeSubscriptionOptions {
  /** An empty directory for the Claude Code process to run in. */
  workDir: string;
  /** The engine program to run, when the host ships its own copy; otherwise the SDK finds one. */
  executablePath?: string | undefined;
  resolveAuth(): Promise<ClaudeAuth>;
  onInternalError(error: unknown, context: string): void;
}

/**
 * Runs turns on a Claude subscription through the Claude Agent SDK.
 *
 * The SDK is used as a model loop and nothing more: every built-in tool is
 * removed, no settings, plugins or MCP servers are loaded from disk, and no
 * session is written. The only tools the model can see are ours, and each of
 * them calls straight back into the gateway.
 */
export class ClaudeSubscriptionEngine implements AgentEngine {
  readonly id = 'claude-subscription';
  readonly defaultModel = 'sonnet';
  readonly defaultEffort: Effort = 'medium';
  // The top tier stays on Opus with more effort: on a subscription, the SDK
  // answers a request for a higher model with Opus anyway.
  readonly defaultRouting: RoutingTable = {
    quick: { model: 'haiku', effort: 'low' },
    standard: { model: 'sonnet', effort: 'medium' },
    complex: { model: 'opus', effort: 'high' },
    deep: { model: 'opus', effort: 'xhigh' },
  };
  readonly #options: ClaudeSubscriptionOptions;

  constructor(options: ClaudeSubscriptionOptions) {
    this.#options = options;
    mkdirSync(options.workDir, { recursive: true, mode: 0o700 });
  }

  async *runTurn(input: EngineTurnInput): AsyncIterable<EngineEvent> {
    const abort = new AbortController();
    const onAbort = (): void => abort.abort();
    input.signal.addEventListener('abort', onAbort, { once: true });

    let finished: EngineEvent | null = null;
    let wroteText = false;

    try {
      const auth = await this.#options.resolveAuth();
      const server = createSdkMcpServer({
        name: SERVER_NAME,
        version: '1.0.0',
        tools: input.tools.map((definition) =>
          tool(
            definition.name,
            definition.description,
            definition.input.shape,
            async (args) => {
              const result = await input.executeTool(definition.name, args);
              return { content: [{ type: 'text', text: result.content }], isError: !result.ok };
            },
            { alwaysLoad: true, annotations: { readOnlyHint: definition.readOnly } },
          ),
        ),
      });

      const options: Options = {
        model: input.model,
        effort: input.effort,
        systemPrompt: input.systemPrompt,
        // No built-in tools and nothing loaded from the user's Claude Code setup.
        tools: [],
        settingSources: [],
        strictMcpConfig: true,
        persistSession: false,
        mcpServers: { [SERVER_NAME]: server },
        // Our tools are pre-approved here because the real decision is made
        // inside each tool by the gateway. Nothing else is approved: default
        // mode refuses whatever no rule allows, and the hook below refuses any
        // tool that is not ours even if one somehow appeared.
        allowedTools: [`${TOOL_PREFIX}*`],
        permissionMode: 'default',
        hooks: {
          PreToolUse: [
            {
              onFailure: 'block',
              hooks: [
                async (hookInput) => {
                  const name = (hookInput as { tool_name?: unknown }).tool_name;
                  if (typeof name === 'string' && name.startsWith(TOOL_PREFIX)) return {};
                  return {
                    hookSpecificOutput: {
                      hookEventName: 'PreToolUse',
                      permissionDecision: 'deny',
                      permissionDecisionReason: 'This tool is not available.',
                    },
                  };
                },
              ],
            },
          ],
        },
        includePartialMessages: true,
        maxTurns: MAX_MODEL_ROUNDS,
        cwd: this.#options.workDir,
        ...(this.#options.executablePath ? { pathToClaudeCodeExecutable: this.#options.executablePath } : {}),
        env: buildEnvironment(auth),
        abortController: abort,
      };

      for await (const message of query({ prompt: buildPrompt(input), options })) {
        if (message.type === 'system' && message.subtype === 'init') {
          const model = (message as { model?: unknown }).model;
          if (typeof model === 'string') yield { type: 'model_resolved', model };
        } else if (message.type === 'stream_event' && message.parent_tool_use_id === null) {
          const event = message.event;
          if (event.type === 'content_block_start' && event.content_block.type === 'text' && wroteText) {
            // Text before and after a tool call arrives as separate blocks.
            yield { type: 'text_delta', text: '\n\n' };
          } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            wroteText = true;
            yield { type: 'text_delta', text: event.delta.text };
          }
        } else if (message.type === 'result') {
          finished = describeResult(message);
        }
      }
    } catch (error) {
      // The SDK also throws after reporting an error result; the result wins.
      if (finished === null) {
        if (input.signal.aborted) {
          finished = { type: 'finished', reason: 'cancelled' };
        } else {
          this.#options.onInternalError(error, 'Claude engine failed');
          finished = { type: 'finished', reason: 'error', error: 'The model request failed.' };
        }
      }
    } finally {
      input.signal.removeEventListener('abort', onAbort);
    }

    yield finished ?? { type: 'finished', reason: input.signal.aborted ? 'cancelled' : 'completed' };
  }

  /** One question, one text answer, with no tools of any kind available. */
  async complete(input: CompletionInput): Promise<string> {
    const abort = new AbortController();
    const onAbort = (): void => abort.abort();
    input.signal.addEventListener('abort', onAbort, { once: true });
    try {
      const auth = await this.#options.resolveAuth();
      let answer = '';
      for await (const message of query({
        prompt: input.prompt,
        options: {
          model: input.model,
          effort: input.effort,
          systemPrompt: input.systemPrompt,
          tools: [],
          settingSources: [],
          strictMcpConfig: true,
          persistSession: false,
          permissionMode: 'default',
          maxTurns: 1,
          cwd: this.#options.workDir,
        ...(this.#options.executablePath ? { pathToClaudeCodeExecutable: this.#options.executablePath } : {}),
          env: buildEnvironment(auth),
          abortController: abort,
        },
      })) {
        if (message.type === 'result' && message.subtype === 'success' && message.is_error !== true) {
          answer = message.result;
        }
      }
      return answer;
    } finally {
      input.signal.removeEventListener('abort', onAbort);
    }
  }
}

function describeResult(message: { subtype: string; is_error?: boolean; result?: unknown }): EngineEvent {
  if (message.subtype === 'success' && message.is_error !== true) {
    return { type: 'finished', reason: 'completed' };
  }
  if (message.subtype === 'error_max_turns') return { type: 'finished', reason: 'turn_limit' };
  const text = typeof message.result === 'string' ? message.result : '';
  if (/not logged in/i.test(text)) {
    return {
      type: 'finished',
      reason: 'error',
      error: 'Claude is not signed in. Sign in to Claude Code on this Mac, or add a Claude token in Settings.',
    };
  }
  return {
    type: 'finished',
    reason: 'error',
    error: text ? `Claude reported a problem: ${text.slice(0, 300)}` : 'The model request failed.',
  };
}

/** Earlier turns are replayed as a transcript; each turn is otherwise independent. */
function buildPrompt(input: EngineTurnInput): string {
  if (input.history.length === 0) return input.userMessage;
  const transcript = input.history
    .map((message) => `${message.role === 'user' ? 'User' : 'Assistant'}: ${message.text}`)
    .join('\n\n');
  return `<conversation_so_far>\n${transcript}\n</conversation_so_far>\n\n${input.userMessage}`;
}

/** The Claude Code process gets a short, explicit environment, never the shell's. */
function buildEnvironment(auth: ClaudeAuth): Record<string, string> {
  const env: Record<string, string> = { MCP_TOOL_TIMEOUT: String(TOOL_TIMEOUT_MS) };
  for (const name of ['PATH', 'HOME', 'USER', 'TMPDIR', 'LANG']) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  if (auth.kind === 'token') {
    env['CLAUDE_CODE_OAUTH_TOKEN'] = auth.token;
    env['CLAUDE_CONFIG_DIR'] = auth.configDir;
  }
  return env;
}
