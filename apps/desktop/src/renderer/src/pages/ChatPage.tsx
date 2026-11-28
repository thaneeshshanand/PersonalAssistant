import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { MESSAGE_LIMIT, type ApprovalRequest, type ChatMessage, type RouteInfo, type Tier } from '@assistant/protocol';
import { ApprovalCard } from '../components/ApprovalCard';
import { Markdown } from '../components/Markdown';
import { Icon } from '../components/Sketch';
import { TIERS } from '../components/RoutingSettings';
import { ToolChip, type ToolChipState } from '../components/ToolChip';
import { core } from '../lib/core';
import { useCoreEvent } from '../lib/events';
import { engineLabel, errorMessage, routeSourceLabel } from '../lib/format';
import { SentenceStream } from '../lib/speakable';
import { speaker, useSpeaking, useSpeechSettings } from '../lib/speech';
import { COUNTDOWN_SECONDS, useHandsFree } from '../lib/useHandsFree';
import { useListening } from '../lib/useListening';
import { isResume } from '../../../listen/resume';
import { useProviders } from '../lib/useProviders';
import { useVoiceSession, voiceStatus } from '../lib/useVoiceSession';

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

/** How long a new request waits for a reply stopped by voice to end before it is sent anyway. */
const STOPPED_TURN_END_MS = 3000;

export function ChatPage({ paused }: { paused: boolean }) {
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [live, setLive] = useState<LiveTurn | null>(null);
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [draft, setDraft] = useState('');
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [tier, setTier] = useState<'auto' | Tier>('auto');
  const [provider, setProvider] = useState('auto');
  const ready = useProviders().providers.filter((item) => item.ready);
  // A provider that was picked and has since been switched off is no longer a choice.
  const pickedProvider = ready.some((item) => item.id === provider) ? provider : 'auto';
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const conversationRef = useRef<string | null>(null);
  conversationRef.current = conversationId;

  // Only the reply's own words are read aloud: never tool titles, approvals or anything else.
  const { speakReplies, listenInApp, listenLanguage, alwaysListen, wakePhrase, interruptByVoice, speaker: reader } = useSpeechSettings();
  /** A reply can be stopped by a stop word: only the natural voice is kept out of the microphone (D-124). */
  const interruptible = interruptByVoice && reader === 'model';
  const speaking = useSpeaking();
  const spoken = useRef(new SentenceStream());
  /** The turn whose reading was stopped: the rest of it stays unsaid. */
  const silenced = useRef<string | null>(null);
  const speakingRef = useRef(speakReplies);
  const stopSpeaking = (): void => {
    spoken.current.reset();
    speaker.cancel();
  };
  const liveRef = useRef<LiveTurn | null>(null);
  liveRef.current = live;
  /**
   * A reply stopped by voice (D-125): the sentences not yet read, beginning
   * with the one it was in, and its turn while that is still writing. What the
   * turn still writes is added here instead of being read.
   */
  const stopped = useRef<{ turnId: string | null; rest: string[] } | null>(null);
  /** The same, for what is shown: 'writing' while the stopped reply's turn is still under way. */
  const [stoppedReply, setStoppedReply] = useState<'none' | 'writing' | 'written'>('none');
  const forgetStopped = (): void => {
    stopped.current = null;
    setStoppedReply('none');
  };
  /** Turns waited for by a new request that had to end them first. */
  const ended = useRef(new Map<string, () => void>());
  /** You asked for quiet: the reply in progress, if any, is not read any further. */
  const silence = (): void => {
    silenced.current = liveRef.current?.turnId ?? null;
    forgetStopped();
    stopSpeaking();
  };
  /** Reads on the reply that was stopped by voice; false when there is none. */
  const readOn = (): boolean => {
    const kept = stopped.current;
    if (kept === null) return false;
    forgetStopped();
    speaker.say(kept.rest);
    return true;
  };

  // What is heard is added to the message box. Only hands-free sends it, after a countdown; it never answers an approval.
  // A request the voice session heard after the wake phrase is sent at once, marked spoken (D-113):
  // the wake phrase is the intent, and the core then asks before any change (D-109).
  const listening = useListening({
    onHeard: (text, now) => {
      if (now) {
        setDraft(text);
        void send({ text, spoken: true });
        return;
      }
      // Hands-free: "continue" after a stop reads the same reply on, and is no message (D-125).
      if (stopped.current !== null && draftRef.current.trim() === '' && isResume(text) && readOn()) return;
      setDraft((current) => (current.trim() === '' ? text : `${current.trimEnd()} ${text}`).slice(0, MESSAGE_LIMIT));
    },
    onError: setError,
  });
  const voice = useVoiceSession({ approvals, speaking });

  const handsFree = useHandsFree({
    // A reply stopped by voice is not in the way: what you say next is heard while it finishes writing.
    busy: (live !== null && stoppedReply !== 'writing') || speaking,
    held: approvals.length > 0 || paused,
    interruptible,
    draft,
    listen: listening,
    send: () => send(),
  });

  // Hands-free and the voice session read every reply aloud, whatever Speak replies says.
  speakingRef.current = speakReplies || handsFree.on || voice.active;

  useEffect(() => {
    if (!speakReplies && !handsFree.on && !voice.active) stopSpeaking();
  }, [speakReplies, handsFree.on, voice.active]);

  // Escape stops the voice, hands-free and listening, wherever the focus is.
  useEffect(() => {
    if (!speaking && !handsFree.on && !listening.on) return;
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      silence();
      handsFree.stop();
      if (listening.on) listening.stop();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [speaking, handsFree.on, listening.on]);

  useEffect(() => {
    if (!paused) return;
    forgetStopped();
    stopSpeaking();
    handsFree.stop();
    if (listening.on) listening.stop();
  }, [paused]);

  // Switched off in Settings while listening: the host has already closed the window.
  useEffect(() => {
    if (!listenInApp && listening.on) listening.stop();
  }, [listenInApp]);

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
    /** Read aloud, or kept for later when this is the reply that was stopped by voice. */
    const say = (sentences: string[]): void => {
      if (stopped.current?.turnId === event.turnId) stopped.current.rest.push(...sentences);
      else speaker.say(sentences);
    };
    switch (event.type) {
      case 'turn_started':
        stopSpeaking();
        silenced.current = null;
        forgetStopped();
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
        if (reading) say(spoken.current.push(event.text));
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
        if (reading && event.message.status === 'complete') say(spoken.current.finish());
        else if (event.message.status !== 'complete') stopSpeaking();
        spoken.current.reset();
        if (stopped.current?.turnId === event.turnId) {
          // What it wrote stays to be read on; nothing more will come.
          stopped.current.turnId = null;
          setStoppedReply('written');
        }
        ended.current.get(event.turnId)?.();
        setMessages((previous) => [...previous, event.message]);
        setLive((turn) => (turn?.turnId === event.turnId ? null : turn));
        return;
    }
  });

  // A stop word was heard while the reply was under way (D-124). The reading
  // stops, and what was left of it is kept so that "continue" can read it on
  // (D-125). A turn still writing may finish its words and do nothing else.
  useCoreEvent('host.voice.interrupted', () => {
    const turn = liveRef.current;
    if (turn !== null && (turn.text === '' || silenced.current === turn.turnId)) {
      // Nothing of the reply to read on: this is the Stop button.
      silence();
      void core.call('chat.cancel', { turnId: turn.turnId }).catch(() => undefined);
      return;
    }
    const rest = speaker.pause();
    if (turn === null && rest.length === 0) {
      silence();
      return;
    }
    stopped.current = { turnId: turn?.turnId ?? null, rest };
    setStoppedReply(turn ? 'writing' : 'written');
    if (turn) void core.call('chat.settle', { turnId: turn.turnId }).catch(() => undefined);
  });

  // A resume word was heard after that (D-125): the same reply is read on. Nothing is sent.
  useCoreEvent('host.voice.resumed', () => {
    readOn();
  });

  // If the core stops in the middle of a reply, nothing more will arrive for
  // that turn, and whatever was waiting for approval was never run.
  useCoreEvent('core.failed', () => {
    stopSpeaking();
    setLive(null);
    setApprovals([]);
  });

  useCoreEvent('approval.requested', (request) => {
    // An approval is answered with a click, never by voice: hands-free ends here.
    handsFree.stop();
    setApprovals((previous) => [...previous.filter((item) => item.id !== request.id), request]);
  });
  useCoreEvent('approval.resolved', ({ id }) => {
    setApprovals((previous) => previous.filter((item) => item.id !== id));
  });

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [messages, live, approvals]);

  /** Sends the message box, or what the voice session heard, which is marked spoken. */
  const send = async (heard?: { text: string; spoken: true }): Promise<boolean> => {
    const text = (heard?.text ?? draft).trim();
    if (!text) return false;
    const turn = liveRef.current;
    if (turn !== null) {
      // Only a reply stopped by voice gives way to a new request: its turn is ended first.
      if (stopped.current?.turnId !== turn.turnId) return false;
      const over = new Promise<void>((resolve) => {
        ended.current.set(turn.turnId, resolve);
        setTimeout(resolve, STOPPED_TURN_END_MS);
      });
      void core.call('chat.cancel', { turnId: turn.turnId }).catch(() => undefined);
      await over;
      ended.current.delete(turn.turnId);
    }
    forgetStopped();
    setError(null);
    // Only what is being sent is taken out of the box; anything typed meanwhile stays.
    setDraft((current) => (current.trim() === text ? '' : current));
    return core
      .call('chat.send', {
        text,
        ...(conversationRef.current ? { conversationId: conversationRef.current } : {}),
        ...(tier === 'auto' ? {} : { tier }),
        ...(pickedProvider === 'auto' ? {} : { provider: pickedProvider }),
        ...(heard ? { spoken: true } : {}),
      })
      .then(
        () => true,
        (cause: unknown) => {
          setDraft(text);
          setError(errorMessage(cause));
          return false;
        },
      );
  };

  const onSubmit = (event: FormEvent): void => {
    event.preventDefault();
    void send();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== 'Escape' && !event.nativeEvent.isComposing) handsFree.typed();
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  const startNew = (): void => {
    handsFree.stop();
    silence();
    setConversationId(null);
    setMessages([]);
    setError(null);
  };

  /** A reply was stopped by voice and a resume word would read it on; the words are English. */
  const canReadOn = stoppedReply !== 'none' && listenLanguage === 'en';
  const empty = messages.length === 0 && live === null;
  // Hands-free is offered once you have sent something in this conversation.
  const talked = live !== null || messages.some((message) => message.role === 'user');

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

      {voice.active && (
        <p className="meta shrink-0 px-11 pb-1.5" role="status" data-testid="voice-status" data-state={voice.state.state}>
          {voiceStatus(voice.state.state, wakePhrase, interruptible, canReadOn)}
        </p>
      )}

      {listening.on && !handsFree.on && !alwaysListen && (
        <p className="meta shrink-0 px-11 pb-1.5" role="status" data-testid="listening-status">
          {listening.loading ? 'Getting ready to listen.' : 'Listening. Click the microphone or press Escape to stop.'}
        </p>
      )}

      {handsFree.on && (
        <p className="meta shrink-0 px-11 pb-1.5" role="status" data-testid="hands-free-status">
          {handsFree.countdown !== null
            ? `Sending in ${handsFree.countdown === 0 ? 1 : handsFree.countdown}. Type or press Escape to stop.`
            : handsFree.typing
              ? 'Hands-free is waiting for you to send what you typed.'
              : handsFree.listening
                ? listening.hearing
                  ? 'Hearing you.'
                  : canReadOn
                    ? 'Stopped. Say continue to go on, or ask something else.'
                    : 'Listening. Speak, then pause.'
                : interruptible && listening.on
                  ? 'Hands-free: say stop or wait to interrupt.'
                  : 'Hands-free: listening starts again after the reply.'}
        </p>
      )}

      <form onSubmit={onSubmit} className="shrink-0 px-11 pb-5 pt-1">
        <div className="flex flex-wrap items-end justify-end gap-3">
          <textarea
            ref={box}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            rows={2}
            maxLength={8000}
            disabled={paused}
            placeholder={paused ? 'The assistant is paused.' : 'Message the assistant…'}
            aria-label="Message"
            className="field selectable min-h-0 min-w-60 flex-1 resize-none"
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
          {listenInApp && !alwaysListen && !handsFree.on && (
            <button
              type="button"
              onClick={listening.toggle}
              aria-pressed={listening.on}
              aria-label={listening.on ? 'Stop listening' : 'Listen'}
              disabled={paused && !listening.on}
              className={`btn h-11.5 px-3.5 ${listening.on ? 'btn-primary' : ''}`}
              title="Say it, and the words are added to the message. The sound stays on this Mac."
              data-testid="listen-button"
            >
              <Icon name="microphone" />
            </button>
          )}
          {listenInApp && !alwaysListen && (talked || handsFree.on) && (handsFree.on || !listening.on) && (
            <button
              type="button"
              onClick={handsFree.toggle}
              aria-pressed={handsFree.on}
              disabled={paused && !handsFree.on}
              className={`btn h-11.5 px-4 ${handsFree.on ? 'btn-primary' : ''}`}
              title={`Reads each reply aloud, then listens on this Mac. What you say is sent ${COUNTDOWN_SECONDS} seconds after you pause.`}
            >
              Hands-free
            </button>
          )}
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
