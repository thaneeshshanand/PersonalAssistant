import { randomUUID } from 'node:crypto';
import { asc, desc, eq } from 'drizzle-orm';
import {
  RpcError,
  type ChatEvent,
  type ChatMessage,
  type ConversationSummary,
  type Effort,
  type ToolCallRecord,
} from '@assistant/protocol';
import { schema, type Db } from '../db/drizzle';
import type { AgentEngine, EngineTool, HistoryMessage } from '../engines/engine';
import type { ToolGateway, TurnContext } from '../gateway/gateway';
import type { Clock } from '../ports';
import type { AclStore } from '../security/acl';
import { buildSystemPrompt } from './prompts';

/** How many earlier messages are replayed to the model each turn. */
const HISTORY_LIMIT = 20;
const TITLE_LENGTH = 60;

type MessageRow = typeof schema.messages.$inferSelect;

export interface ChatDeps {
  db: Db;
  clock: Clock;
  engine: AgentEngine;
  gateway: ToolGateway;
  acl: AclStore;
  emit(event: ChatEvent): void;
  onInternalError(error: unknown, context: string): void;
}

export interface SendParams {
  conversationId?: string | undefined;
  text: string;
  model?: string | undefined;
  effort?: Effort | undefined;
}

/**
 * Runs chat turns: stores the conversation, hands each turn to the engine,
 * relays streamed output to clients, and records the result.
 */
export class ChatService {
  readonly #deps: ChatDeps;
  readonly #running = new Map<string, AbortController>();
  readonly #busyConversations = new Set<string>();

  constructor(deps: ChatDeps) {
    this.#deps = deps;
  }

  send(params: SendParams): { conversationId: string; turnId: string } {
    const { db, clock, engine } = this.#deps;
    if (this.#deps.acl.paused()) {
      throw new RpcError('paused', 'The assistant is paused. Resume it to continue.');
    }

    const now = clock.now().toISOString();
    let conversationId = params.conversationId;
    if (conversationId === undefined) {
      conversationId = randomUUID();
      db.insert(schema.conversations)
        .values({ id: conversationId, title: titleFrom(params.text), createdAt: now, updatedAt: now })
        .run();
    } else {
      const exists = db
        .select({ id: schema.conversations.id })
        .from(schema.conversations)
        .where(eq(schema.conversations.id, conversationId))
        .get();
      if (!exists) throw new RpcError('not_found', 'That conversation does not exist.');
    }
    if (this.#busyConversations.has(conversationId)) {
      throw new RpcError('busy', 'Wait for the current reply to finish.');
    }

    const history = this.#history(conversationId);
    const userRow: MessageRow = {
      id: randomUUID(),
      conversationId,
      role: 'user',
      text: params.text,
      toolCalls: '[]',
      engine: null,
      model: null,
      effort: null,
      tainted: false,
      status: 'complete',
      createdAt: now,
    };
    db.insert(schema.messages).values(userRow).run();

    const turnId = randomUUID();
    const model = params.model ?? engine.defaultModel;
    const effort = params.effort ?? engine.defaultEffort;
    this.#busyConversations.add(conversationId);
    this.#deps.emit({
      type: 'turn_started',
      conversationId,
      turnId,
      userMessage: toMessage(userRow),
      engine: engine.id,
      model,
      effort,
    });

    void this.#run({ conversationId, turnId, text: params.text, history, model, effort });
    return { conversationId, turnId };
  }

  cancel(turnId: string): void {
    this.#running.get(turnId)?.abort();
  }

  /** Stops every running turn. Used when the assistant is paused. */
  cancelAll(): void {
    for (const controller of this.#running.values()) controller.abort();
  }

  history(conversationId: string): ChatMessage[] {
    return this.#deps.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.conversationId, conversationId))
      .orderBy(asc(schema.messages.createdAt))
      .all()
      .map(toMessage);
  }

  conversations(): ConversationSummary[] {
    return this.#deps.db
      .select()
      .from(schema.conversations)
      .orderBy(desc(schema.conversations.updatedAt))
      .limit(100)
      .all()
      .map((row) => ({ id: row.id, title: row.title, updatedAt: row.updatedAt }));
  }

  #history(conversationId: string): HistoryMessage[] {
    return this.history(conversationId)
      .filter((message) => message.text.length > 0)
      .slice(-HISTORY_LIMIT)
      .map((message) => ({ role: message.role, text: message.text }));
  }

  async #run(turn: {
    conversationId: string;
    turnId: string;
    text: string;
    history: HistoryMessage[];
    model: string;
    effort: Effort;
  }): Promise<void> {
    const { db, clock, engine, gateway, emit } = this.#deps;
    const { conversationId, turnId } = turn;
    const controller = new AbortController();
    this.#running.set(turnId, controller);

    const toolCalls: ToolCallRecord[] = [];
    const context: TurnContext = {
      conversationId,
      turnId,
      mode: 'interactive',
      engine: engine.id,
      model: turn.model,
      effort: turn.effort,
      signal: controller.signal,
      state: { tainted: false, writes: 0 },
      onToolStarted: (event) => emit({ type: 'tool_started', conversationId, turnId, ...event }),
      onToolFinished: (call) => {
        toolCalls.push(call);
        emit({ type: 'tool_finished', conversationId, turnId, call });
      },
    };

    // The model is only told about tools whose capability is switched on. The
    // gateway still checks every call, so this is about clarity, not safety.
    const tools: EngineTool[] = gateway.available().map((tool) => ({
      name: tool.name,
      description: tool.description,
      input: tool.input,
      readOnly: tool.effect === 'read',
    }));

    let text = '';
    let status: ChatMessage['status'] = 'complete';
    let note: string | null = null;

    try {
      const events = engine.runTurn({
        systemPrompt: buildSystemPrompt(
          clock.now(),
          this.#deps.acl
            .list()
            .filter((capability) => capability.state === 'off')
            .map((capability) => capability.label),
        ),
        history: turn.history,
        userMessage: turn.text,
        model: turn.model,
        effort: turn.effort,
        tools,
        executeTool: (name, input) => gateway.execute(name, input, context),
        signal: controller.signal,
      });
      for await (const event of events) {
        if (event.type === 'text_delta') {
          text += event.text;
          emit({ type: 'text_delta', conversationId, turnId, text: event.text });
        } else if (event.reason === 'cancelled') {
          status = 'cancelled';
        } else if (event.reason === 'error') {
          status = 'error';
          note = event.error ?? 'Something went wrong while answering.';
        } else if (event.reason === 'turn_limit') {
          note = 'I stopped because this was taking too many steps.';
        }
      }
    } catch (error) {
      this.#deps.onInternalError(error, 'Chat turn failed');
      status = controller.signal.aborted ? 'cancelled' : 'error';
      if (status === 'error') note = 'Something went wrong while answering.';
    }

    if (note !== null) text = text.length > 0 ? `${text}\n\n${note}` : note;

    const now = clock.now().toISOString();
    const row: MessageRow = {
      id: randomUUID(),
      conversationId,
      role: 'assistant',
      text,
      toolCalls: JSON.stringify(toolCalls),
      engine: engine.id,
      model: turn.model,
      effort: turn.effort,
      tainted: context.state.tainted,
      status,
      createdAt: now,
    };
    try {
      db.insert(schema.messages).values(row).run();
      db.update(schema.conversations)
        .set({ updatedAt: now })
        .where(eq(schema.conversations.id, conversationId))
        .run();
    } catch (error) {
      this.#deps.onInternalError(error, 'Could not store the reply');
    } finally {
      this.#running.delete(turnId);
      this.#busyConversations.delete(conversationId);
    }
    emit({ type: 'turn_finished', conversationId, turnId, message: toMessage(row) });
  }
}

function titleFrom(text: string): string {
  const firstLine = text.trim().split('\n')[0] ?? '';
  return firstLine.length <= TITLE_LENGTH ? firstLine : `${firstLine.slice(0, TITLE_LENGTH - 1)}…`;
}

function toMessage(row: MessageRow): ChatMessage {
  return {
    id: row.id,
    conversationId: row.conversationId,
    role: row.role,
    text: row.text,
    toolCalls: JSON.parse(row.toolCalls) as ToolCallRecord[],
    engine: row.engine,
    model: row.model,
    effort: row.effort as Effort | null,
    status: row.status,
    createdAt: row.createdAt,
  };
}
