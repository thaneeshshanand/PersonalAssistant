import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

// The reminder card's whole surface: take what to show and what sound to make,
// and say which button was pressed or that the sound has ended. Nothing else.
contextBridge.exposeInMainWorld('card', {
  onView: (listener: (view: unknown) => void): void => {
    ipcRenderer.on('card:view', (_event: IpcRendererEvent, view: unknown) => listener(view));
  },
  onSound: (listener: (sound: unknown) => void): void => {
    ipcRenderer.on('card:sound', (_event: IpcRendererEvent, sound: unknown) => listener(sound));
  },
  report: (report: unknown): void => ipcRenderer.send('card:report', report),
});
