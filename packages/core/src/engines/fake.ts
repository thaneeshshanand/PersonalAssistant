import type { Effort, RoutingTable } from '@assistant/protocol';
import {
  createEventQueue,
  type AgentEngine,
  type CompletionInput,
  type EngineEvent,
  type EngineTurnInput,
} from './engine';

/**
 * A scripted stand-in for a model. Tests use it to drive the gateway with
 * exact, repeatable tool requests, including hostile ones, without calling a
 * provider. It reaches tools the same way a real engine does.
 */

export interface FakeTurn {
  userMessage: string;
  /** The model and effort this turn was routed to. */
  model: string;
  effort: Effort;
  /** Aborted when the turn is cancelled or runs out of time, as a real engine would notice. */
  signal: AbortSignal;
  toolNames: string[];
  say(text: string): void;
  callTool(name: string, input: unknown): Promise<{ ok: boolean; content: string }>;
}

export type FakeScript = (turn: FakeTurn) => Promise<void>;

/** Answers one-shot questions, such as the router's "how demanding is this?". */
export type FakeCompletion = (input: CompletionInput) => Promise<string> | string;

/** True when a one-shot question is the independent risk check rather than request grading. */
export function isRiskCheck(input: CompletionInput): boolean {
  return input.prompt.includes('<proposed_action>');
}

/** Grades every request "standard" and finds every action in keeping with the request. */
export const agreeableCompletion: FakeCompletion = (input) =>
  isRiskCheck(input) ? '{"verdict":"ok","reason":"This matches what you asked for."}' : 'standard';

export class FakeEngine implements AgentEngine {
  readonly id = 'fake';
  readonly defaultModel = 'fake-standard';
  readonly defaultEffort: Effort = 'medium';
  readonly defaultRouting: RoutingTable = {
    quick: { model: 'fake-quick', effort: 'low' },
    standard: { model: 'fake-standard', effort: 'medium' },
    complex: { model: 'fake-complex', effort: 'high' },
    deep: { model: 'fake-deep', effort: 'xhigh' },
  };
  readonly #script: FakeScript;
  readonly #completion: FakeCompletion;

  constructor(script: FakeScript = demoScript, completion: FakeCompletion = agreeableCompletion) {
    this.#script = script;
    this.#completion = completion;
  }

  async complete(input: CompletionInput): Promise<string> {
    return this.#completion(input);
  }

  runTurn(input: EngineTurnInput): AsyncIterable<EngineEvent> {
    const queue = createEventQueue<EngineEvent>();
    queue.push({ type: 'model_resolved', model: input.model });
    const turn: FakeTurn = {
      userMessage: input.userMessage,
      model: input.model,
      effort: input.effort,
      signal: input.signal,
      toolNames: input.tools.map((tool) => tool.name),
      say: (text) => queue.push({ type: 'text_delta', text }),
      callTool: (name, toolInput) => input.executeTool(name, toolInput),
    };
    this.#script(turn)
      .then(() =>
        queue.push({ type: 'finished', reason: input.signal.aborted ? 'cancelled' : 'completed' }),
      )
      .catch(() => queue.push({ type: 'finished', reason: 'error', error: 'The fake engine script failed.' }))
      .finally(() => queue.close());
    return queue;
  }
}

/**
 * A tiny command language, enough to exercise the app by hand and in
 * end-to-end tests:
 *
 *   add todo <title>      list todos      remove todo <id>
 *   add <n> todos         birthday <name> <day>/<month>
 *   write file <path> <text>     replace file <path> <text>     read file <path>
 *   remind <seconds>s <message>
 */
export const demoScript: FakeScript = async (turn) => {
  const message = turn.userMessage.trim();
  let match: RegExpMatchArray | null;

  if ((match = message.match(/^add (\d+) todos$/i))) {
    const count = Number(match[1]);
    let added = 0;
    for (let index = 1; index <= count; index++) {
      const result = await turn.callTool('todo_add', { title: `Item ${index}` });
      if (result.ok) added += 1;
    }
    turn.say(`Added ${added} of ${count} todos.`);
  } else if ((match = message.match(/^add todo (.+)$/i))) {
    const result = await turn.callTool('todo_add', { title: match[1] });
    turn.say(result.ok ? `Added "${match[1]}" to your list.` : `I could not add that. ${result.content}`);
  } else if (/^list todos$/i.test(message)) {
    const result = await turn.callTool('todo_list', {});
    turn.say(result.ok ? `Your todos: ${result.content}` : `I could not read your todos. ${result.content}`);
  } else if ((match = message.match(/^remove todo (\S+)$/i))) {
    const result = await turn.callTool('todo_delete', { id: match[1] });
    turn.say(result.ok ? 'Removed.' : `I could not remove that. ${result.content}`);
  } else if ((match = message.match(/^birthday (.+) (\d{1,2})\/(\d{1,2})$/i))) {
    const result = await turn.callTool('birthday_add', {
      name: match[1],
      day: Number(match[2]),
      month: Number(match[3]),
    });
    turn.say(result.ok ? `Saved ${match[1]}'s birthday.` : `I could not save that. ${result.content}`);
  } else if ((match = message.match(/^(write|replace) file (\S+) (.+)$/i))) {
    const result = await turn.callTool('file_write', {
      path: match[2],
      content: match[3],
      ...(match[1]?.toLowerCase() === 'replace' ? { overwrite: true } : {}),
    });
    turn.say(result.ok ? `Wrote ${match[2]}.` : `I could not write that. ${result.content}`);
  } else if ((match = message.match(/^read file (\S+)$/i))) {
    const result = await turn.callTool('file_read', { path: match[1] });
    turn.say(result.ok ? `Here it is: ${result.content}` : `I could not read that. ${result.content}`);
  } else if ((match = message.match(/^remind (\d+)s (.+)$/i))) {
    const result = await turn.callTool('reminder_set', {
      message: match[2],
      fireAt: new Date(Date.now() + Number(match[1]) * 1000).toISOString(),
    });
    turn.say(result.ok ? `I will remind you: ${match[2]}.` : `I could not set that. ${result.content}`);
  } else if (/^show formatting$/i.test(message)) {
    turn.say(
      [
        'Here is **bold text** and a list:',
        '',
        '- first item',
        '- second item',
        '',
        '<script>globalThis.__markdownScriptRan = true</script>',
        '',
        '<img src="https://example.com/track.png?data=secret" onerror="globalThis.__markdownImgRan = true">',
        '',
        '![tracker](https://example.com/pixel.png?data=secret)',
        '',
        'A [link](https://example.com/page) too.',
      ].join('\n'),
    );
  } else {
    turn.say('This is the scripted test engine. Try "add todo buy milk" or "list todos".');
  }
};
