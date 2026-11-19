import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { ApprovalRequest, ChatMessage } from '@assistant/protocol';
import { ApprovalCard } from '../components/ApprovalCard';
import { ToolChip, type ToolChipState } from '../components/ToolChip';
import { core } from '../lib/core';
import { useCoreEvent } from '../lib/events';
import { engineLabel, errorMessage } from '../lib/format';

/** A reply that is still being produced. */
interface LiveTurn {
  turnId: string;
  text: string;
  tools: ToolChipState[];
  engine: string;
  model: string;
  effort: string;
}

export function ChatPage({ paused }: { paused: boolean }) {
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [live, setLive] = useState<LiveTurn | null>(null);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const conversationRef = useRef<string | null>(null);
  conversationRef.current = conversationId;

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

    switch (event.type) {
      case 'turn_started':
        setConversationId(event.conversationId);
        setMessages((previous) => [...previous, event.userMessage]);
        setLive({
          turnId: event.turnId,
          text: '',
          tools: [],
          engine: event.engine,
          model: event.model,
          effort: event.effort,
        });
        return;
      case 'text_delta':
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
        setMessages((previous) => [...previous, event.message]);
        setLive((turn) => (turn?.turnId === event.turnId ? null : turn));
        return;
    }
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
      .call('chat.send', conversationId ? { conversationId, text } : { text })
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
      <div className="flex shrink-0 items-center justify-between border-b border-line px-6 pb-2">
        <h1 className="text-sm font-semibold">Chat</h1>
        <button
          type="button"
          onClick={startNew}
          disabled={live !== null || empty}
          className="rounded-md px-2 py-1 text-muted hover:bg-line/60 hover:text-ink disabled:opacity-40"
        >
          New chat
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4" data-testid="chat-log">
        {empty && (
          <div className="flex h-full flex-col items-center justify-center text-center text-muted">
            <p className="text-base text-ink">What can I help with?</p>
            <p className="mt-1 max-w-sm">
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
            <div className="space-y-1">
              {live.tools.map((tool) => (
                <ToolChip key={tool.phase === 'running' ? tool.callId : tool.call.callId} state={tool} />
              ))}
            </div>
            {live.text && <p className="selectable mt-2 whitespace-pre-wrap leading-relaxed">{live.text}</p>}
            {!live.text && live.tools.length === 0 && <p className="text-muted">Thinking…</p>}
          </div>
        )}

        {approvals.map((request) => (
          <ApprovalCard key={request.id} request={request} />
        ))}
        <div ref={bottom} />
      </div>

      {error && (
        <p className="shrink-0 px-6 pb-2 text-bad" role="alert">
          {error}
        </p>
      )}

      <form onSubmit={onSubmit} className="shrink-0 border-t border-line p-4">
        <div className="flex items-end gap-2">
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            rows={2}
            maxLength={8000}
            disabled={paused}
            placeholder={paused ? 'The assistant is paused.' : 'Message the assistant…'}
            aria-label="Message"
            className="selectable min-h-0 flex-1 resize-none rounded-lg border border-line bg-canvas px-3 py-2 outline-none focus:border-accent disabled:opacity-60"
          />
          {live ? (
            <button
              type="button"
              onClick={() => void core.call('chat.cancel', { turnId: live.turnId })}
              className="rounded-lg border border-line px-4 py-2 font-medium hover:bg-line/50"
            >
              Stop
            </button>
          ) : (
            <button
              type="submit"
              disabled={paused || draft.trim().length === 0}
              className="rounded-lg bg-accent px-4 py-2 font-medium text-white disabled:opacity-40"
            >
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
        <p className="selectable max-w-[80%] whitespace-pre-wrap rounded-2xl bg-accent/15 px-3.5 py-2 leading-relaxed">
          {message.text}
        </p>
      </div>
    );
  }
  return (
    <div className="mb-5" data-testid="message" data-role="assistant" data-status={message.status}>
      {message.toolCalls.length > 0 && (
        <div className="mb-2 space-y-1">
          {message.toolCalls.map((call) => (
            <ToolChip key={call.callId} state={{ phase: 'finished', call }} />
          ))}
        </div>
      )}
      {message.text && (
        <p className={`selectable whitespace-pre-wrap leading-relaxed ${message.status === 'error' ? 'text-bad' : ''}`}>
          {message.text}
        </p>
      )}
      <p className="mt-1.5 text-[11px] text-muted">
        {engineLabel(message.engine)} · {message.model} · {message.effort}
        {message.status === 'cancelled' && ' · stopped'}
      </p>
    </div>
  );
}
