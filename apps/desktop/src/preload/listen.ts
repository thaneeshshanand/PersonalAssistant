import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

// The listening window's whole surface: take start and stop, hand back text
// and how listening is going. Nothing else, and nothing that carries sound.
// In wake mode the page hands back only what followed the wake phrase, and ''
// for the phrase alone (D-111); in interrupt mode only what began with a stop
// word (D-124). The host knows which mode it asked for and checks again.
contextBridge.exposeInMainWorld('listening', {
  onCommand: (listener: (command: unknown) => void): void => {
    ipcRenderer.on('listen:command', (_event: IpcRendererEvent, command: unknown) => listener(command));
  },
  heard: (text: unknown): void => ipcRenderer.send('listen:heard', text),
  state: (state: unknown): void => ipcRenderer.send('listen:state', state),
});
