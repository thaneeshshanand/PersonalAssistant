/// <reference types="vite/client" />

interface AssistantBridge {
  request(method: string, params: unknown): Promise<unknown>;
  onEvent(listener: (topic: string, payload: unknown) => void): () => void;
}

interface Window {
  assistant: AssistantBridge;
}
