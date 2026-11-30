/** The listening window's whole bridge to the main process (preload/listen.ts). */
interface ListeningBridge {
  onCommand(
    listener: (
      command:
        | { kind: 'start'; language: string; wake: { phrase: string } | null; interrupt?: unknown; words?: unknown; shortWords?: unknown; saveAgain?: unknown }
        | { kind: 'stop' },
    ) => void,
  ): void;
  /**
   * In wake mode only what followed the wake phrase, or '' when only the phrase was said.
   * In interrupt mode only a stretch that began with a stop word or the phrase (D-124).
   */
  heard(text: string): void;
  state(state: { state: 'loading' | 'listening' | 'hearing' | 'off'; problem: 'microphone' | 'model' | null }): void;
}

interface Window {
  listening: ListeningBridge;
}
