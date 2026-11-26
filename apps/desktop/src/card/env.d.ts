/** The reminder card's whole bridge to the main process (preload/card.ts). */
interface CardBridge {
  onView(listener: (view: unknown) => void): void;
  onSound(listener: (sound: unknown) => void): void;
  report(report: { kind: 'done' | 'snooze'; key: string } | { kind: 'sounded'; seq: number }): void;
}

interface Window {
  card: CardBridge;
}
