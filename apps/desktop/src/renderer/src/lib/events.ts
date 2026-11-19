import { useEffect, useRef } from 'react';
import { events, type EventPayload, type EventTopic } from '@assistant/protocol';

/** Subscribes to one core event. Payloads that do not match the schema are ignored. */
export function onCoreEvent<T extends EventTopic>(
  topic: T,
  handler: (payload: EventPayload<T>) => void,
): () => void {
  return window.assistant.onEvent((incoming, payload) => {
    if (incoming !== topic) return;
    const parsed = events[topic].safeParse(payload);
    if (parsed.success) handler(parsed.data as EventPayload<T>);
  });
}

/** React wrapper around onCoreEvent that always calls the latest handler. */
export function useCoreEvent<T extends EventTopic>(
  topic: T,
  handler: (payload: EventPayload<T>) => void,
): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => onCoreEvent(topic, (payload) => latest.current(payload)), [topic]);
}
