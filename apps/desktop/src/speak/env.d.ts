/** The speaking window's whole bridge to the main process (preload/speak.ts). */
interface SpeakingBridge {
  onCommand(
    listener: (
      command:
        | { kind: 'say'; seq: number; sentences: string[]; voice: string; rate: number }
        | { kind: 'stop'; seq: number },
    ) => void,
  ): void;
  state(state: { seq: number; speaking: boolean; problem: 'model' | null; done: number }): void;
}

interface Window {
  speaking: SpeakingBridge;
}
