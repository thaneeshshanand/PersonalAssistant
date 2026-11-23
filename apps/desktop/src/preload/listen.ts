import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

// The listening window's whole surface: take start and stop, hand back text
// and how listening is going. Nothing else, and nothing that carries sound.
contextBridge.exposeInMainWorld('listening', {
  onCommand: (listener: (command: unknown) => void): void => {
    ipcRenderer.on('listen:command', (_event: IpcRendererEvent, command: unknown) => listener(command));
  },
  heard: (text: unknown): void => ipcRenderer.send('listen:heard', text),
  state: (state: unknown): void => ipcRenderer.send('listen:state', state),
});
