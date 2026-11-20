import { randomUUID } from 'node:crypto';
import { asc, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  RpcError,
  type ChatEvent,
  type ChatMessage,
  type ConversationSummary,
  type Effort,
  type RouteInfo,
  type Tier,
  type ToolCallRecord,
} from '@assistant/protocol';
import { schema, type Db } from '../db/drizzle';
import type { AgentEngine, EngineTool, HistoryMessage } from '../engines/engine';
import type { ToolGateway, TurnContext } from '../gateway/gateway';
import type { Clock } from '../ports';
import type { AclStore } from '../security/acl';
import type { AuditLog } from '../security/audit';
import type { MemoryStore } from '../stores/memory';
import { promptContext } from './context';
import { buildSystemPrompt } from './prompts';
import type { ModelRouter, Route } from './router';

/** How many earlier messages are replayed to the model each turn. */
const HISTORY_LIMIT = 20;
const TITLE_LENGTH = 60;
/** A request can move up at most this many tiers before it has to finish where it is. */
const MAX_ESCALATIONS = 2;
const ESCALATE_TOOL = 'escalate';
const MS_PER_DAY = 86_400_000;

type MessageRow = typeof schema.messages.$inferSelect;

export interface ChatDeps {
  db: Db;
  clock: Clock;
  engine: AgentEngine;
  gateway: ToolGateway;
  router: ModelRouter;
  acl: AclStore;
  audit: AuditLog;
  memory: MemoryStore;
  /** Working notes for the model that depend on what is connected right now. */
  promptNotes?: (() => string[]) | undefined;
  emit(event: ChatEvent): void;
  onInternalError(error: unknown, context: string): void;
}

export interface SendParams {
  conversationId?: string | undefined;
  text: string;
  tier?: Tier | undefined;
  model?: string | undefined;
  effort?: Effort | undefined;
}

export interface UsageRow {
  tier: Tier | null;
  model: string;
  effort: Effort | null;
  replies: number;
}

/**
 * Runs chat turns: stores the conversation, chooses a model for each request,
 * hands the turn to the engine, relays streamed output to clients, and records
 * the result.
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
    // If an earlier reply in this conversation was shaped by outside content,
    // that content may still be steering the model, so the caution carries over.
    const carriedTaint = this.#deps.db
      .select({ tainted: schema.messages.tainted })
      .from(schema.messages)
      .where(eq(schema.messages.conversationId, conversationId))
      .orderBy(desc(schema.messages.createdAt))
      .limit(HISTORY_LIMIT)
      .all()
      .some((row) => row.tainted);
    const userRow: MessageRow = {
      id: randomUUID(),
      conversationId,
      role: 'user',
      text: params.text,
      toolCalls: '[]',
      engine: null,
      model: null,
      effort: null,
      tier: null,
      routeSource: null,
      routeReason: null,
      tainted: false,
      status: 'complete',
      createdAt: now,
    };
    db.insert(schema.messages).values(userRow).run();

    const turnId = randomUUID();
    this.#busyConversations.add(conversationId);
    // The message appears at once; the model is named as soon as it is chosen.
    this.#deps.emit({
      type: 'turn_started',
      conversationId,
      turnId,
      userMessage: toMessage(userRow),
      engine: engine.id,
      model: '',
      effort: engine.defaultEffort,
      route: { tier: 'standard', source: 'fallback', reason: 'Choosing a model…' },
    });

    void this.#run({ conversationId, turnId, params, history, carriedTaint });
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

  /** How many replies each model produced over the last `days` days. */
  usage(days: number): UsageRow[] {
    const since = new Date(this.#deps.clock.now().getTime() - days * MS_PER_DAY).toISOString();
    const counts = new Map<string, UsageRow>();
    for (const row of this.#deps.db.select().from(schema.messages).where(eq(schema.messages.role, 'assistant')).all()) {
      if (row.createdAt < since || row.model === null) continue;
      const key = `${row.tier}|${row.model}|${row.effort}`;
      const entry = counts.get(key) ?? {
        tier: row.tier as Tier | null,
        model: row.model,
        effort: row.effort as Effort | null,
        replies: 0,
      };
      entry.replies += 1;
      counts.set(key, entry);
    }
    return [...counts.values()].sort((a, b) => b.replies - a.replies);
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
    params: SendParams;
    history: HistoryMessage[];
    carriedTaint: boolean;
  }): Promise<void> {
    const { db, clock, engine, gateway, router, emit } = this.#deps;
    const { conversationId, turnId, params } = turn;
    const controller = new AbortController();
    this.#running.set(turnId, controller);

    const toolCalls: ToolCallRecord[] = [];
    let text = '';
    let status: ChatMessage['status'] = 'complete';
    let note: string | null = null;
    let route: Route | null = null;
    let answeredBy: string | null = null;
    // Shared across attempts so that writes and outside content are remembered.
    const state = { tainted: turn.carriedTaint, writes: 0 };

    try {
      route = await router.route({
        text: params.text,
        tier: params.tier,
        model: params.model,
        effort: params.effort,
        signal: controller.signal,
      });

      for (let escalations = 0; ; escalations++) {
        const current: Route = route;
        emit({
          type: 'route_changed',
          conversationId,
          turnId,
          model: current.model,
          effort: current.effort,
          route: current.info,
          restarted: escalations > 0,
        });
        if (escalations > 0) text = '';

        // Stopping one attempt (to move up a tier) must not look like the user cancelling.
        const attempt = new AbortController();
        const signal = AbortSignal.any([controller.signal, attempt.signal]);
        const pending: { moveUp: Route | null } = { moveUp: null };
        const mayEscalate = current.info.source !== 'manual' && escalations < MAX_ESCALATIONS;

        const context: TurnContext = {
          conversationId,
          turnId,
          userRequest: params.text,
          mode: 'interactive',
          engine: engine.id,
          model: current.model,
          effort: current.effort,
          signal,
          state,
          onToolStarted: (event) => emit({ type: 'tool_started', conversationId, turnId, ...event }),
          onToolFinished: (call) => {
            toolCalls.push(call);
            emit({ type: 'tool_finished', conversationId, turnId, call });
          },
        };

        /**
         * Moving up re-runs the request from the start, so it is only allowed
         * while nothing has been changed yet; otherwise changes would repeat.
         */
        const tryEscalate = (reason: string): boolean => {
          if (!mayEscalate || state.writes > 0 || pending.moveUp !== null) return false;
          const next = router.escalate(current.info.tier, reason);
          if (!next) return false;
          pending.moveUp = next;
          return true;
        };

        // The model is only told about tools whose capability is switched on. The
        // gateway still checks every call, so this is about clarity, not safety.
        const tools: EngineTool[] = gateway.available().map((tool) => ({
          name: tool.name,
          description: tool.description,
          input: tool.input,
          readOnly: tool.effect === 'read',
        }));
        if (mayEscalate && router.escalate(current.info.tier, '') !== null) tools.push(ESCALATE);

        let limitReached = false;
        const events = engine.runTurn({
          systemPrompt: buildSystemPrompt(promptContext(this.#deps)),
          history: turn.history,
          userMessage: params.text,
          model: current.model,
          effort: current.effort,
          tools,
          executeTool: async (name, input) => {
            if (name !== ESCALATE_TOOL) return gateway.execute(name, input, context);
            if (!tryEscalate('The first model asked for a more capable one.')) {
              return { ok: false, content: 'Switching is not possible now. Continue as well as you can.' };
            }
            attempt.abort();
            return { ok: true, content: 'Handing over to a more capable model.' };
          },
          signal,
        });

        for await (const event of events) {
          if (event.type === 'text_delta') {
            if (pending.moveUp !== null) continue;
            text += event.text;
            emit({ type: 'text_delta', conversationId, turnId, text: event.text });
          } else if (event.type === 'model_resolved') {
            answeredBy = event.model;
            if (event.model !== current.model) {
              emit({
                type: 'route_changed',
                conversationId,
                turnId,
                model: event.model,
                effort: current.effort,
                route: current.info,
                restarted: false,
              });
            }
          } else if (event.reason === 'cancelled') {
            if (pending.moveUp === null) status = 'cancelled';
          } else if (event.reason === 'error') {
            status = 'error';
            note = event.error ?? 'Something went wrong while answering.';
          } else if (event.reason === 'turn_limit') {
            limitReached = true;
          }
        }

        if (limitReached && !tryEscalate('The first attempt ran out of steps.')) {
          note = 'I stopped because this was taking too many steps.';
        }
        const next = pending.moveUp;
        if (next === null || controller.signal.aborted) {
          if (controller.signal.aborted) status = 'cancelled';
          break;
        }
        this.#deps.audit.append({
          kind: 'route.escalated',
          actor: 'system',
          conversationId,
          turnId,
          data: { from: current.info.tier, to: next.info.tier, reason: next.info.reason },
        });
        route = next;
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
      model: answeredBy ?? route?.model ?? null,
      effort: route?.effort ?? null,
      tier: route?.info.tier ?? null,
      routeSource: route?.info.source ?? null,
      routeReason: route?.info.reason ?? null,
      tainted: state.tainted,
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

/** Offered to the model alongside the real tools; handled here, never by the gateway. */
const ESCALATE: EngineTool = {
  name: ESCALATE_TOOL,
  description:
    'Hand this request to a more capable model. Use it only when the request needs more careful reasoning than you can give, and only before you have changed anything.',
  input: z.strictObject({ reason: z.string().max(200).describe('Why more capability is needed, in a few words.') }),
  readOnly: true,
};

function titleFrom(text: string): string {
  const firstLine = text.trim().split('\n')[0] ?? '';
  return firstLine.length <= TITLE_LENGTH ? firstLine : `${firstLine.slice(0, TITLE_LENGTH - 1)}…`;
}

function toMessage(row: MessageRow): ChatMessage {
  const route: RouteInfo | null =
    row.tier === null
      ? null
      : {
          tier: row.tier as Tier,
          source: (row.routeSource ?? 'fallback') as RouteInfo['source'],
          reason: row.routeReason ?? '',
        };
  return {
    id: row.id,
    conversationId: row.conversationId,
    role: row.role,
    text: row.text,
    toolCalls: JSON.parse(row.toolCalls) as ToolCallRecord[],
    engine: row.engine,
    model: row.model,
    effort: row.effort as Effort | null,
    route,
    status: row.status,
    createdAt: row.createdAt,
  };
}
