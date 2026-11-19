import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

// The whole surface the page can reach: send an API request, and listen for
// core events. No Node, no Electron, no file or network primitives.
contextBridge.exposeInMainWorld('assistant', {
  request: (method: string, params: unknown): Promise<unknown> =>
    ipcRenderer.invoke('assistant:request', method, params),

  onEvent: (listener: (topic: string, payload: unknown) => void): (() => void) => {
    const wrapped = (_event: IpcRendererEvent, topic: string, payload: unknown): void =>
      listener(topic, payload);
    ipcRenderer.on('assistant:event', wrapped);
    return () => {
      ipcRenderer.removeListener('assistant:event', wrapped);
    };
  },
});
