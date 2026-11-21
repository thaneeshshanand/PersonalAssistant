import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { ApprovalRequest, ChatMessage, RouteInfo, Tier } from '@assistant/protocol';
import { ApprovalCard } from '../components/ApprovalCard';
import { Markdown } from '../components/Markdown';
import { TIERS } from '../components/RoutingSettings';
import { ToolChip, type ToolChipState } from '../components/ToolChip';
import { core } from '../lib/core';
import { useCoreEvent } from '../lib/events';
import { engineLabel, errorMessage, routeSourceLabel } from '../lib/format';
import { SentenceStream } from '../lib/speakable';
import { speaker, useSpeaking, useSpeechSettings } from '../lib/speech';
import { useProviders } from '../lib/useProviders';

/** A reply that is still being produced. */
interface LiveTurn {
  turnId: string;
  text: string;
  tools: ToolChipState[];
  engine: string;
  /** Empty until the router has chosen. */
  model: string;
  effort: string;
  route: RouteInfo;
}

export function ChatPage({ paused }: { paused: boolean }) {
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [live, setLive] = useState<LiveTurn | null>(null);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [draft, setDraft] = useState('');
  const [tier, setTier] = useState<'auto' | Tier>('auto');
  const [provider, setProvider] = useState('auto');
  const ready = useProviders().providers.filter((item) => item.ready);
  // A provider that was picked and has since been switched off is no longer a choice.
  const pickedProvider = ready.some((item) => item.id === provider) ? provider : 'auto';
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const conversationRef = useRef<string | null>(null);
  conversationRef.current = conversationId;

  // Only the reply's own words are read aloud: never tool titles, approvals or anything else.
  const { speakReplies } = useSpeechSettings();
  const speaking = useSpeaking();
  const spoken = useRef(new SentenceStream());
  /** The turn whose reading was stopped: the rest of it stays unsaid. */
  const silenced = useRef<string | null>(null);
  const speakingRef = useRef(speakReplies);
  speakingRef.current = speakReplies;
  const stopSpeaking = (): void => {
    spoken.current.reset();
    speaker.cancel();
  };
  const liveRef = useRef<LiveTurn | null>(null);
  liveRef.current = live;
  /** You asked for quiet: the reply in progress, if any, is not read any further. */
  const silence = (): void => {
    silenced.current = liveRef.current?.turnId ?? null;
    stopSpeaking();
  };

  useEffect(() => {
    if (!speakReplies) stopSpeaking();
  }, [speakReplies]);

  // Escape stops the voice, wherever the focus is.
  useEffect(() => {
    if (!speaking) return;
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') silence();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [speaking]);

  useEffect(() => {
    if (paused) stopSpeaking();
  }, [paused]);

  // Pick up where the last session left off.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { conversations } = await core.call('chat.conversations', {});
        const latest = conversations[0];
        if (latest && !cancelled) {
          const history = await core.call('chat.history', { conversationId: latest.id });
          if (cancelled) return;
          setConversationId(latest.id);
          setMessages(history.messages);
        }
        const pending = await core.call('approvals.pending', {});
        if (!cancelled) setApprovals(pending.approvals);
      } catch (cause) {
        if (!cancelled) setError(errorMessage(cause));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useCoreEvent('chat.event', (event) => {
    const current = conversationRef.current;
    if (current !== null && event.conversationId !== current) return;

    const reading = speakingRef.current && silenced.current !== event.turnId;
    switch (event.type) {
      case 'turn_started':
        stopSpeaking();
        silenced.current = null;
        setConversationId(event.conversationId);
        setMessages((previous) => [...previous, event.userMessage]);
        setLive({
          turnId: event.turnId,
          text: '',
          tools: [],
          engine: event.engine,
          model: event.model,
          effort: event.effort,
          route: event.route,
        });
        return;
      case 'route_changed':
        if (event.restarted) stopSpeaking();
        setLive((turn) =>
          turn?.turnId === event.turnId
            ? {
                ...turn,
                engine: event.engine,
                model: event.model,
                effort: event.effort,
                route: event.route,
                // A restart means another model is starting the answer again.
                text: event.restarted ? '' : turn.text,
              }
            : turn,
        );
        return;
      case 'text_delta':
        if (reading) speaker.say(spoken.current.push(event.text));
        setLive((turn) => (turn?.turnId === event.turnId ? { ...turn, text: turn.text + event.text } : turn));
        return;
      case 'tool_started':
        setLive((turn) =>
          turn?.turnId === event.turnId
            ? { ...turn, tools: [...turn.tools, { phase: 'running', callId: event.callId, title: event.title }] }
            : turn,
        );
        return;
      case 'tool_finished':
        setLive((turn) =>
          turn?.turnId === event.turnId
            ? {
                ...turn,
                tools: turn.tools.map((tool) =>
                  tool.phase === 'running' && tool.callId === event.call.callId
                    ? { phase: 'finished', call: event.call }
                    : tool,
                ),
              }
            : turn,
        );
        return;
      case 'turn_finished':
        if (reading && event.message.status === 'complete') speaker.say(spoken.current.finish());
        else if (event.message.status !== 'complete') stopSpeaking();
        spoken.current.reset();
        setMessages((previous) => [...previous, event.message]);
        setLive((turn) => (turn?.turnId === event.turnId ? null : turn));
        return;
    }
  });

  // If the core stops in the middle of a reply, nothing more will arrive for
  // that turn, and whatever was waiting for approval was never run.
  useCoreEvent('core.failed', () => {
    stopSpeaking();
    setLive(null);
    setApprovals([]);
  });

  useCoreEvent('approval.requested', (request) => {
    setApprovals((previous) => [...previous.filter((item) => item.id !== request.id), request]);
  });
  useCoreEvent('approval.resolved', ({ id }) => {
    setApprovals((previous) => previous.filter((item) => item.id !== id));
  });

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [messages, live, approvals]);

  const send = (): void => {
    const text = draft.trim();
    if (!text || live !== null) return;
    setError(null);
    setDraft('');
    core
      .call('chat.send', {
        text,
        ...(conversationId ? { conversationId } : {}),
        ...(tier === 'auto' ? {} : { tier }),
        ...(pickedProvider === 'auto' ? {} : { provider: pickedProvider }),
      })
      .catch((cause: unknown) => {
        setDraft(text);
        setError(errorMessage(cause));
      });
  };

  const onSubmit = (event: FormEvent): void => {
    event.preventDefault();
    send();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    }
  };

  const startNew = (): void => {
    setConversationId(null);
    setMessages([]);
    setError(null);
  };

  const empty = messages.length === 0 && live === null;

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-start justify-between gap-4 px-11 pb-2 pt-0.5">
        <h1 className="page-title">Chat</h1>
        <button type="button" onClick={startNew} disabled={live !== null || empty} className="btn">
          New chat
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-11 py-4" data-testid="chat-log">
        {empty && (
          <div className="flex h-full flex-col items-center justify-center text-center text-muted">
            <p className="text-2xl text-ink">What can I help with?</p>
            <p className="mt-2 max-w-md">
              Ask me to add a todo, set a reminder or save a birthday. Anything that changes more than a little
              asks for your approval first.
            </p>
          </div>
        )}

        {messages.map((message) => (
          <MessageView key={message.id} message={message} />
        ))}

        {live && (
          <div className="mb-4" data-testid="live-turn">
            <div className="flex flex-col gap-1.5">
              {live.tools.map((tool) => (
                <ToolChip key={tool.phase === 'running' ? tool.callId : tool.call.callId} state={tool} />
              ))}
            </div>
            {live.text && (
              <div className="mt-2 max-w-[680px]">
                <Markdown text={live.text} />
              </div>
            )}
            {!live.text && live.tools.length === 0 && <p className="text-muted">Thinking…</p>}
            <p className="meta mt-1.5" data-testid="live-route" title={live.route.reason}>
              {live.model === ''
                ? 'Choosing a model…'
                : `${engineLabel(live.engine)} · ${live.model} · ${live.effort} · ${live.route.tier}, ${routeSourceLabel(live.route.source)}`}
            </p>
          </div>
        )}

        {approvals.map((request) => (
          <ApprovalCard key={request.id} request={request} />
        ))}
        <div ref={bottom} />
      </div>

      {error && (
        <p className="shrink-0 px-11 pb-2 text-bad" role="alert">
          {error}
        </p>
      )}

      <form onSubmit={onSubmit} className="shrink-0 px-11 pb-5 pt-1">
        <div className="flex items-end gap-3">
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            rows={2}
            maxLength={8000}
            disabled={paused}
            placeholder={paused ? 'The assistant is paused.' : 'Message the assistant…'}
            aria-label="Message"
            className="field selectable min-h-0 min-w-0 flex-1 resize-none"
          />
          {ready.length > 1 && (
            <select
              value={pickedProvider}
              onChange={(event) => setProvider(event.target.value)}
              aria-label="Provider"
              data-testid="chat-provider"
              title="Any uses the first provider in your order that can answer. Choose one to decide yourself."
              className="field h-11.5"
            >
              <option value="auto">Any provider</option>
              {ready.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          )}
          <select
            value={tier}
            onChange={(event) => setTier(event.target.value as 'auto' | Tier)}
            aria-label="Model level"
            title="Auto grades each request and picks the model. Choose a level to decide yourself."
            className="field h-11.5"
          >
            <option value="auto">Auto</option>
            {TIERS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
          {speaking && (
            <button type="button" onClick={silence} className="btn h-11.5 px-5" title="Escape also stops it">
              Stop speaking
            </button>
          )}
          {live ? (
            <button
              type="button"
              onClick={() => {
                silence();
                void core.call('chat.cancel', { turnId: live.turnId });
              }}
              className="btn h-11.5 px-5"
            >
              Stop
            </button>
          ) : (
            <button type="submit" disabled={paused || draft.trim().length === 0} className="btn btn-primary h-11.5 px-5">
              Send
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

function MessageView({ message }: { message: ChatMessage }) {
  if (message.role === 'user') {
    return (
      <div className="mb-4 flex justify-end" data-testid="message" data-role="user">
        <p className="bubble selectable">{message.text}</p>
      </div>
    );
  }
  return (
    <div className="mb-5" data-testid="message" data-role="assistant" data-status={message.status}>
      {message.toolCalls.length > 0 && (
        <div className="mb-2 flex flex-col gap-1.5">
          {message.toolCalls.map((call) => (
            <ToolChip key={call.callId} state={{ phase: 'finished', call }} />
          ))}
        </div>
      )}
      {message.text && (
        <div className={`max-w-[680px] ${message.status === 'error' ? 'text-bad' : ''}`} data-testid="message-text">
          <Markdown text={message.text} />
        </div>
      )}
      <p className="meta mt-1.5" data-testid="message-route" title={message.route?.reason}>
        {message.model === null
          ? engineLabel(message.engine)
          : `${engineLabel(message.engine)} · ${message.model} · ${message.effort}`}
        {message.route && ` · ${message.route.tier}, ${routeSourceLabel(message.route.source)}`}
        {message.status === 'cancelled' && ' · stopped'}
      </p>
    </div>
  );
}
