/** The listening window's whole bridge to the main process (preload/listen.ts). */
interface ListeningBridge {
  onCommand(listener: (command: { kind: 'start'; language: string } | { kind: 'stop' }) => void): void;
  heard(text: string): void;
  state(state: { state: 'loading' | 'listening' | 'hearing' | 'off'; problem: 'microphone' | 'model' | null }): void;
}

interface Window {
  listening: ListeningBridge;
}
