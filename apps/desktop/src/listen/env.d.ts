/** The listening window's whole bridge to the main process (preload/listen.ts). */
interface ListeningBridge {
  onCommand(
    listener: (
      command:
        | { kind: 'start'; language: string; wake: { phrase: string } | null; words?: unknown }
        | { kind: 'stop' },
    ) => void,
  ): void;
  /** In wake mode only what followed the wake phrase, or '' when only the phrase was said. */
  heard(text: string): void;
  state(state: { state: 'loading' | 'listening' | 'hearing' | 'off'; problem: 'microphone' | 'model' | null }): void;
}

interface Window {
  listening: ListeningBridge;
}
