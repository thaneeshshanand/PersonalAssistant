import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

type Listener = (topic: string, payload: unknown) => void;

// One listener on the channel hands each event to every subscriber, so the
// page can subscribe as often as it likes.
const listeners = new Set<Listener>();
ipcRenderer.on('assistant:event', (_event: IpcRendererEvent, topic: string, payload: unknown) => {
  for (const listener of listeners) listener(topic, payload);
});

// The whole surface the page can reach: send an API request, and listen for
// core events. No Node, no Electron, no file or network primitives.
contextBridge.exposeInMainWorld('assistant', {
  request: (method: string, params: unknown): Promise<unknown> =>
    ipcRenderer.invoke('assistant:request', method, params),

  onEvent: (listener: Listener): (() => void) => {
    // Each subscription is its own entry, even for the same function.
    const wrapped: Listener = (topic, payload) => listener(topic, payload);
    listeners.add(wrapped);
    return () => {
      listeners.delete(wrapped);
    };
  },
});
