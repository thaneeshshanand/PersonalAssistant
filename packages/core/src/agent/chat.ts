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
import type { EngineTool, HistoryMessage } from '../engines/engine';
import type { ToolGateway, TurnContext } from '../gateway/gateway';
import type { Clock } from '../ports';
import type { AclStore } from '../security/acl';
import type { AuditLog } from '../security/audit';
import type { MemoryStore } from '../stores/memory';
import { promptContext } from './context';
import { buildSystemPrompt } from './prompts';
import type { Candidate, ProviderRegistry } from './providers';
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
  providers: ProviderRegistry;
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
  /** Have this provider answer, rather than the first that can. */
  provider?: string | undefined;
  model?: string | undefined;
  effort?: Effort | undefined;
  /** The message was spoken (D-109): changes are confirmed before they run. */
  spoken?: boolean | undefined;
  /** The message followed the wake phrase: it leaves a conversation that has read outside content (D-132). */
  afterWake?: boolean | undefined;
}

export interface UsageRow {
  engine: string | null;
  tier: Tier | null;
  model: string;
  effort: Effort | null;
  replies: number;
}

/**
 * Runs chat turns: stores the conversation, chooses a provider and a model for
 * each request, hands the turn to that provider's engine, relays streamed
 * output to clients, and records the result.
 *
 * A request can change hands part-way: up to a more capable model, across to
 * a provider that is allowed to see calendar and file content, or on to the
 * next provider when the first cannot answer. Each of these starts the reply
 * again, so none of them happens once something has been changed.
 */
export class ChatService {
  readonly #deps: ChatDeps;
  readonly #running = new Map<string, AbortController>();
  /** For each running turn, what says it may only finish its words (D-125). */
  readonly #settled = new Map<string, AbortController>();
  readonly #busyConversations = new Set<string>();

  constructor(deps: ChatDeps) {
    this.#deps = deps;
  }

  /** Whether a reply still replayed in this conversation was written after reading outside content. */
  #readOutside(conversationId: string): boolean {
    return this.#deps.db
      .select({ tainted: schema.messages.tainted })
      .from(schema.messages)
      .where(eq(schema.messages.conversationId, conversationId))
      .orderBy(desc(schema.messages.createdAt))
      .limit(HISTORY_LIMIT)
      .all()
      .some((row) => row.tainted);
  }

  send(params: SendParams): { conversationId: string; turnId: string } {
    const { db, clock } = this.#deps;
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
      // A request that followed the wake phrase does not go on in a chat that
      // has read outside content: it starts a new one, with none of that chat's
      // history, exactly as "New chat" would (D-132).
      if (params.afterWake === true && this.#readOutside(conversationId)) {
        conversationId = randomUUID();
        db.insert(schema.conversations)
          .values({ id: conversationId, title: titleFrom(params.text), createdAt: now, updatedAt: now })
          .run();
      }
    }
    if (this.#busyConversations.has(conversationId)) {
      throw new RpcError('busy', 'Wait for the current reply to finish.');
    }

    const replayed = this.#replayed(conversationId);
    const history: HistoryMessage[] = replayed.map((message) => ({ role: message.role, text: message.text }));
    // A reply written after reading the calendar or a file may repeat what was
    // read. While such a reply is among those replayed, the conversation goes
    // only to providers that may see that content.
    const carriedPrivate = replayed.some((message) =>
      message.toolCalls.some((call) => this.#deps.gateway.touchesPrivateContent(call.tool)),
    );
    // If an earlier reply in this conversation was shaped by outside content,
    // that content may still be steering the model, so the caution carries over.
    const carriedTaint = this.#readOutside(conversationId);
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
      engine: '',
      model: '',
      effort: 'medium',
      route: { tier: 'standard', source: 'fallback', reason: 'Choosing a model…' },
    });

    void this.#run({ conversationId, turnId, params, history, carriedTaint, carriedPrivate });
    return { conversationId, turnId };
  }

  cancel(turnId: string): void {
    this.#running.get(turnId)?.abort();
  }

  /**
   * The user said stop while the reply was being read aloud (D-125). The turn
   * may finish writing, so the reply can be read on later, and from now on
   * every tool it asks for is refused. It cannot be undone for that turn.
   */
  settle(turnId: string): void {
    this.#settled.get(turnId)?.abort();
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
      const key = `${row.engine}|${row.tier}|${row.model}|${row.effort}`;
      const entry = counts.get(key) ?? {
        engine: row.engine,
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

  /** The earlier messages that are sent to the model again with the next request. */
  #replayed(conversationId: string): ChatMessage[] {
    return this.history(conversationId)
      .filter((message) => message.text.length > 0)
      .slice(-HISTORY_LIMIT);
  }

  async #run(turn: {
    conversationId: string;
    turnId: string;
    params: SendParams;
    history: HistoryMessage[];
    carriedTaint: boolean;
    carriedPrivate: boolean;
  }): Promise<void> {
    const { db, clock, providers, gateway, router, emit } = this.#deps;
    const { conversationId, turnId, params } = turn;
    const controller = new AbortController();
    this.#running.set(turnId, controller);
    const settled = new AbortController();
    this.#settled.set(turnId, settled);

    const toolCalls: ToolCallRecord[] = [];
    let text = '';
    let status: ChatMessage['status'] = 'complete';
    let note: string | null = null;
    let route: Route | null = null;
    let answeredBy: string | null = null;
    // Shared across attempts so that writes and outside content are remembered.
    const state = { tainted: turn.carriedTaint, writes: 0, private: turn.carriedPrivate };

    try {
      // Who could answer, in the order they are tried. A conversation that
      // already holds calendar or file content is offered only to providers
      // that may see it. A model named outright belongs to one provider.
      const filter = { only: params.provider, needPrivate: turn.carriedPrivate };
      const candidates: Candidate[] = providers.candidates(filter).slice(0, params.model ? 1 : undefined);
      const first = candidates[0];
      if (first === undefined) {
        status = 'error';
        note = providers.whyNone(filter);
      } else {
        const info = await router.grade(
          { text: params.text, tier: params.tier, model: params.model, effort: params.effort, signal: controller.signal },
          first,
        );
        const chosenByHand = info.source === 'manual';
        route = router.resolve(first, info, { model: params.model, effort: params.effort });
        let index = 0;
        let escalations = 0;

        for (let attempts = 0; ; attempts++) {
          const current: Route = route;
          const candidate: Candidate = candidates[index]!;
          emit({
            type: 'route_changed',
            conversationId,
            turnId,
            engine: current.provider,
            model: current.model,
            effort: current.effort,
            route: current.info,
            restarted: attempts > 0,
          });
          if (attempts > 0) text = '';
          status = 'complete';
          note = null;
          answeredBy = null;

          // Stopping one attempt (to change hands) must not look like the user cancelling.
          const attempt = new AbortController();
          const signal = AbortSignal.any([controller.signal, attempt.signal]);
          const pending: { next: { route: Route; index: number; kind: 'escalated' | 'handover' | 'failover' } | null } = {
            next: null,
          };
          const mayEscalate = !chosenByHand && escalations < MAX_ESCALATIONS;
          const callsBefore = toolCalls.length;
          const writesBefore = state.writes;
          /** The next provider in line that may see calendar and file content. */
          const allowedAfter = (): number =>
            candidates.findIndex((other, position) => position > index && other.privateContent);

          const context: TurnContext = {
            conversationId,
            turnId,
            userRequest: params.text,
            mode: 'interactive',
            spoken: params.spoken === true,
            engine: current.provider,
            engineLabel: candidate.label,
            model: current.model,
            effort: current.effort,
            privateContent: candidate.privateContent,
            signal,
            wordsOnly: settled.signal,
            state,
            onToolStarted: (event) => emit({ type: 'tool_started', conversationId, turnId, ...event }),
            onToolFinished: (call) => {
              toolCalls.push(call);
              emit({ type: 'tool_finished', conversationId, turnId, call });
            },
          };

          /**
           * Changing hands re-runs the request from the start, so it is only
           * allowed while nothing has been changed yet; otherwise changes would repeat.
           */
          const tryEscalate = (reason: string): boolean => {
            // Told to finish in words, the answer is not started again by another model.
            if (settled.signal.aborted) return false;
            if (!mayEscalate || state.writes > 0 || pending.next !== null) return false;
            const next = router.escalate(candidate, current.info.tier, reason);
            if (!next) return false;
            pending.next = { route: next, index, kind: 'escalated' };
            return true;
          };
          const tryHandover = (): boolean => {
            if (settled.signal.aborted || state.writes > 0 || pending.next !== null) return false;
            const position = allowedAfter();
            const other = candidates[position];
            if (other === undefined) return false;
            const reason = `${candidate.label} may not see calendar or file content, so ${other.label} took over.`;
            pending.next = {
              route: router.resolve(other, { tier: current.info.tier, source: 'handover', reason }),
              index: position,
              kind: 'handover',
            };
            return true;
          };

          // The model is only told about tools whose capability is switched on.
          // Calendar and file tools are offered to a provider that may not see
          // their results only when asking for one can hand the request to a
          // provider that may. The gateway still checks every call, so this is
          // about clarity, not safety.
          const canHandOver = allowedAfter() !== -1;
          const tools: EngineTool[] = gateway
            .available(undefined, { withoutPrivate: !candidate.privateContent && !canHandOver })
            .map((tool) => ({
              name: tool.name,
              description: tool.description,
              input: tool.input,
              readOnly: tool.effect === 'read',
            }));
          if (mayEscalate && router.escalate(candidate, current.info.tier, '') !== null) tools.push(ESCALATE);

          const notes = promptContext(this.#deps);
          if (!candidate.privateContent && !canHandOver) {
            notes.notes.push(
              `Calendar and file tools are not available: ${candidate.label} is not allowed to see calendar or file content. If asked for something that needs them, say this can be changed under Permissions, Model providers.`,
            );
          }

          let limitReached = false;
          let failure: string | null = null;
          const events = current.engine.runTurn({
            systemPrompt: buildSystemPrompt(notes),
            history: turn.history,
            userMessage: params.text,
            model: current.model,
            effort: current.effort,
            tools,
            executeTool: async (name, input) => {
              if (name === ESCALATE_TOOL) {
                if (!tryEscalate('The first model asked for a more capable one.')) {
                  return { ok: false, content: 'Switching is not possible now. Continue as well as you can.' };
                }
                attempt.abort();
                return { ok: true, content: 'Handing over to a more capable model.' };
              }
              if (!candidate.privateContent && gateway.touchesPrivateContent(name) && tryHandover()) {
                attempt.abort();
                return { ok: true, content: 'Handing over to a model that may read this.' };
              }
              return gateway.execute(name, input, context);
            },
            signal,
          });

          for await (const event of events) {
            if (event.type === 'text_delta') {
              if (pending.next !== null) continue;
              text += event.text;
              emit({ type: 'text_delta', conversationId, turnId, text: event.text });
            } else if (event.type === 'model_resolved') {
              answeredBy = event.model;
              if (event.model !== current.model) {
                emit({
                  type: 'route_changed',
                  conversationId,
                  turnId,
                  engine: current.provider,
                  model: event.model,
                  effort: current.effort,
                  route: current.info,
                  restarted: false,
                });
              }
            } else if (event.reason === 'cancelled') {
              if (pending.next === null) status = 'cancelled';
            } else if (event.reason === 'error') {
              failure = event.error ?? 'Something went wrong while answering.';
            } else if (event.reason === 'turn_limit') {
              limitReached = true;
            }
          }

          if (failure !== null && pending.next === null && !controller.signal.aborted) {
            // A provider that fails before saying or doing anything can be
            // replaced by the next in line without the user losing anything.
            const untouched =
              !settled.signal.aborted && text === '' && toolCalls.length === callsBefore && state.writes === writesBefore;
            const position = untouched
              ? candidates.findIndex((other, at) => at > index && (!state.private || other.privateContent))
              : -1;
            const other = candidates[position];
            if (other !== undefined) {
              const reason = `${candidate.label} could not answer, so ${other.label} did. ${failure}`;
              pending.next = {
                route: router.resolve(other, { tier: current.info.tier, source: 'failover', reason }),
                index: position,
                kind: 'failover',
              };
            } else {
              status = 'error';
              note = failure;
            }
          }
          if (limitReached && !tryEscalate('The first attempt ran out of steps.')) {
            note = 'I stopped because this was taking too many steps.';
          }
          const next = pending.next;
          if (next === null || controller.signal.aborted) {
            if (controller.signal.aborted) status = 'cancelled';
            break;
          }
          this.#deps.audit.append({
            kind: `route.${next.kind}`,
            actor: 'system',
            conversationId,
            turnId,
            data: {
              from: `${candidate.label} · ${current.info.tier}`,
              to: `${providers.label(next.route.provider)} · ${next.route.info.tier}`,
              reason: next.route.info.reason,
            },
          });
          if (next.kind === 'escalated') escalations += 1;
          route = next.route;
          index = next.index;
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
      engine: route?.provider ?? null,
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
      this.#settled.delete(turnId);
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
