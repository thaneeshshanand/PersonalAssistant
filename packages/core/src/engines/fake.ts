import type { Effort, RoutingTable } from '@assistant/protocol';
import {
  createEventQueue,
  type AgentEngine,
  type CompletionInput,
  type EngineEvent,
  type EngineTurnInput,
} from './engine';
import { DICTATION_MARK } from '../notes/dictation';

/**
 * A scripted stand-in for a model. Tests use it to drive the gateway with
 * exact, repeatable tool requests, including hostile ones, without calling a
 * provider. It reaches tools the same way a real engine does.
 */

export interface FakeTurn {
  userMessage: string;
  /** The earlier messages of the conversation this turn was given. */
  history: ReadonlyArray<{ role: string; text: string }>;
  /** The instructions this turn was given, including anything remembered about the user. */
  systemPrompt: string;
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

/** True when a one-shot question is dictation into a note (D-129). */
export function isDictation(input: CompletionInput): boolean {
  return input.prompt.startsWith(DICTATION_MARK);
}

/**
 * Dictation as the scripted engine takes it: "make that a list" puts a dash
 * before each line, "scratch that" takes the last change back, "hello there"
 * is not for the note, and anything else is written down as heard.
 */
function scriptedDictation(input: CompletionInput): string {
  const { note, heard } = JSON.parse(input.prompt.slice(DICTATION_MARK.length, input.prompt.lastIndexOf('</dictation>'))) as {
    note: string;
    heard: string;
  };
  const said = heard.trim().replace(/[.!?]$/, '');
  if (/^make that a list$/i.test(said)) {
    const text = note.split('\n').map((line) => (line === '' || line.startsWith('- ') ? line : `- ${line}`)).join('\n');
    return JSON.stringify({ action: 'rewrite', text });
  }
  if (/^scratch that$/i.test(said)) return '{"action":"undo"}';
  if (/^hello there$/i.test(said)) return '{"action":"none"}';
  return JSON.stringify({ action: 'append', text: said });
}

/** Grades every request "standard", finds every action in keeping with the request, and takes dictation. */
export const agreeableCompletion: FakeCompletion = (input) =>
  isRiskCheck(input)
    ? '{"verdict":"ok","reason":"This matches what you asked for."}'
    : isDictation(input)
      ? scriptedDictation(input)
      : 'standard';

export class FakeEngine implements AgentEngine {
  readonly id: string;
  readonly defaultRouting: RoutingTable;
  readonly #script: FakeScript;
  readonly #completion: FakeCompletion;

  /** A second scripted engine in one test is given its own id, which also prefixes its model names. */
  constructor(script: FakeScript = demoScript, completion: FakeCompletion = agreeableCompletion, id = 'fake') {
    this.#script = script;
    this.#completion = completion;
    this.id = id;
    this.defaultRouting = {
      quick: { model: `${id}-quick`, effort: 'low' },
      standard: { model: `${id}-standard`, effort: 'medium' },
      complex: { model: `${id}-complex`, effort: 'high' },
      deep: { model: `${id}-deep`, effort: 'xhigh' },
    };
  }

  async complete(input: CompletionInput): Promise<string> {
    return this.#completion(input);
  }

  runTurn(input: EngineTurnInput): AsyncIterable<EngineEvent> {
    const queue = createEventQueue<EngineEvent>();
    queue.push({ type: 'model_resolved', model: input.model });
    const turn: FakeTurn = {
      userMessage: input.userMessage,
      history: input.history,
      systemPrompt: input.systemPrompt,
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
 *   add note <title>: <text>     list notes     read note <id>
 *   append <text> to note <id>   replace note <id> <text>     remove note <id>
 *   show note <id>               start note <title>
 *   add todo <title> from note <id>
 *   write file <path> <text>     replace file <path> <text>     read file <path>
 *   remind <seconds>s <message>
 *   remember <text>       recall       forget <text>
 *   list events           add event <title> in <hours>h
 *   move first event <hours>h     delete first event     invite <email> to first event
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
  } else if ((match = message.match(/^add todo (.+) from note (\S+)$/i))) {
    const result = await turn.callTool('todo_add', { title: match[1], noteId: match[2] });
    turn.say(result.ok ? `Added "${match[1]}", linked to the note.` : `I could not add that. ${result.content}`);
  } else if ((match = message.match(/^start note (.+)$/i))) {
    // A new, empty note to write in: added, then put on screen.
    const added = await turn.callTool('note_add', { title: match[1] });
    const id = added.ok ? (JSON.parse(added.content) as { note: { id: string } }).note.id : null;
    const shown = id === null ? null : await turn.callTool('note_show', { id });
    turn.say(shown?.ok ? `Started "${match[1]?.trim()}". Say dictate to fill it.` : `I could not start that. ${(shown ?? added).content}`);
  } else if ((match = message.match(/^add note ([^:]+)(?::\s*(.+))?$/i))) {
    const result = await turn.callTool('note_add', { title: match[1], ...(match[2] ? { body: match[2] } : {}) });
    turn.say(result.ok ? `Saved the note "${match[1]?.trim()}".` : `I could not save that. ${result.content}`);
  } else if (/^list notes$/i.test(message)) {
    const result = await turn.callTool('note_list', {});
    turn.say(result.ok ? `Your notes: ${result.content}` : `I could not read your notes. ${result.content}`);
  } else if ((match = message.match(/^read note (\S+)$/i))) {
    const result = await turn.callTool('note_read', { id: match[1] });
    turn.say(result.ok ? `It says: ${result.content}` : `I could not read that. ${result.content}`);
  } else if ((match = message.match(/^show note (\S+)$/i))) {
    const result = await turn.callTool('note_show', { id: match[1] });
    turn.say(result.ok ? 'Opened.' : `I could not open that. ${result.content}`);
  } else if ((match = message.match(/^append (.+) to note (\S+)$/i))) {
    const result = await turn.callTool('note_append', { id: match[2], text: match[1] });
    turn.say(result.ok ? 'Added to the note.' : `I could not add that. ${result.content}`);
  } else if ((match = message.match(/^replace note (\S+) (.+)$/i))) {
    const result = await turn.callTool('note_update', { id: match[1], body: match[2] });
    turn.say(result.ok ? 'Replaced the text.' : `I could not change that. ${result.content}`);
  } else if ((match = message.match(/^remove note (\S+)$/i))) {
    const result = await turn.callTool('note_delete', { id: match[1] });
    turn.say(result.ok ? 'Removed.' : `I could not remove that. ${result.content}`);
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
    turn.say(result.ok ? 'Reminder set.' : `I could not set that. ${result.content}`);
  } else if ((match = message.match(/^remember (.+)$/i))) {
    const result = await turn.callTool('memory_save', { content: match[1] });
    turn.say(result.ok ? 'I will remember that.' : `I could not remember that. ${result.content}`);
  } else if (/^recall$/i.test(message)) {
    const notes = remembered(turn.systemPrompt);
    turn.say(notes.length === 0 ? 'I remember nothing about you.' : `I remember: ${notes.map((note) => note.content).join('; ')}`);
  } else if ((match = message.match(/^forget (.+)$/i))) {
    const note = remembered(turn.systemPrompt).find((candidate) => candidate.content.includes(match![1]!));
    const result = note ? await turn.callTool('memory_delete', { id: note.id }) : { ok: false, content: 'I had not remembered that.' };
    turn.say(result.ok ? 'Forgotten.' : `I could not forget that. ${result.content}`);
  } else if (/^list events$/i.test(message)) {
    const result = await turn.callTool('calendar_list_events', nextWeek());
    turn.say(result.ok ? `Your events: ${eventTitles(result.content).join(', ') || 'none'}` : `I could not read your calendar. ${result.content}`);
  } else if ((match = message.match(/^add event (.+) in (\d+)h$/i))) {
    const start = Date.now() + Number(match[2]) * 3_600_000;
    const result = await turn.callTool('calendar_create_event', {
      title: match[1],
      start: new Date(start).toISOString(),
      end: new Date(start + 3_600_000).toISOString(),
    });
    turn.say(result.ok ? `Added "${match[1]}" to your calendar.` : `I could not add that. ${result.content}`);
  } else if ((match = message.match(/^(move|delete) first event(?: (\d+)h)?$/i)) || (match = message.match(/^(invite) (\S+) to first event$/i))) {
    const listed = await turn.callTool('calendar_list_events', nextWeek());
    const first = firstEvent(listed.content);
    if (!listed.ok || first === null) {
      turn.say(listed.ok ? 'There is no event to change.' : `I could not read your calendar. ${listed.content}`);
    } else if (match[1]!.toLowerCase() === 'delete') {
      const result = await turn.callTool('calendar_delete_event', { eventId: first.id, calendarId: first.calendarId });
      turn.say(result.ok ? 'Deleted.' : `I could not delete that. ${result.content}`);
    } else if (match[1]!.toLowerCase() === 'invite') {
      const result = await turn.callTool('calendar_invite_guests', { eventId: first.id, calendarId: first.calendarId, emails: [match[2]] });
      turn.say(result.ok ? 'Invited.' : `I could not invite them. ${result.content}`);
    } else {
      const shift = Number(match[2] ?? '1') * 3_600_000;
      const result = await turn.callTool('calendar_update_event', {
        eventId: first.id,
        calendarId: first.calendarId,
        start: new Date(new Date(first.start).getTime() + shift).toISOString(),
        end: new Date(new Date(first.end).getTime() + shift).toISOString(),
      });
      turn.say(result.ok ? 'Moved.' : `I could not move that. ${result.content}`);
    }
  } else if (/^read aloud$/i.test(message)) {
    turn.say('Here is a command:\n\n```sh\nrm -rf /tmp/never-said\n```\n\nSee [the guide](https://example.com/never-said) for more. That is all.');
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

const nextWeek = (): { from: string; to: string } => ({
  from: new Date().toISOString(),
  to: new Date(Date.now() + 7 * 86_400_000).toISOString(),
});

interface ListedEvent {
  id: string;
  calendarId: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
}

/** The events in a calendar listing, read out of its fence as a model would read them. */
export function listedEvents(content: string): ListedEvent[] {
  const json = content.match(/<untrusted_data>\n([\s\S]*?)\n<\/untrusted_data>/)?.[1];
  if (json === undefined) return [];
  try {
    return (JSON.parse(json) as { events?: ListedEvent[] }).events ?? [];
  } catch {
    return [];
  }
}

const eventTitles = (content: string): string[] => listedEvents(content).map((event) => event.title);
const firstEvent = (content: string): ListedEvent | null => listedEvents(content).find((event) => !event.allDay) ?? null;

/** The notes the system prompt lists inside <user_memory>, as a model would read them. */
export function remembered(systemPrompt: string): Array<{ id: string; content: string }> {
  const block = systemPrompt.match(/<user_memory>\n([\s\S]*?)\n<\/user_memory>/)?.[1] ?? '';
  return [...block.matchAll(/^- \(([0-9a-f]+)\) (.*)$/gm)].map((line) => ({ id: line[1]!, content: line[2]! }));
}
