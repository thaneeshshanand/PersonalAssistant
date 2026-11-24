import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

// The speaking window's whole surface: take "say" and "stop", and say how far
// it has got. Nothing else, and nothing that carries text or sound back.
contextBridge.exposeInMainWorld('speaking', {
  onCommand: (listener: (command: unknown) => void): void => {
    ipcRenderer.on('speak:command', (_event: IpcRendererEvent, command: unknown) => listener(command));
  },
  state: (state: unknown): void => ipcRenderer.send('speak:state', state),
});
