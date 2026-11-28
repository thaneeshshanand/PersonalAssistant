/**
 * Sentences in order, each made into sound while the one before it plays, so
 * there are no gaps. Stopping drops whatever was waiting at once. A sentence
 * that cannot be made is skipped.
 */
export class SentenceQueue<Item, Sound> {
  private waiting: Item[] = [];
  /** Bumped by stop, so a run that was stopped sees it and gives up. */
  private generation = 0;
  private running = false;

  constructor(
    private readonly make: (item: Item) => Promise<Sound | null>,
    private readonly play: (sound: Sound) => Promise<void>,
    /** Called once the last sound has ended, never after a stop. */
    private readonly finished: () => void,
    /** Called each time an item has been played to its end, or skipped; never after a stop. */
    private readonly played: (item: Item) => void = () => undefined,
  ) {}

  get busy(): boolean {
    return this.running;
  }

  add(items: Item[]): void {
    this.waiting.push(...items);
    if (!this.running) void this.run(this.generation);
  }

  stop(): void {
    this.generation += 1;
    this.waiting = [];
    this.running = false;
  }

  private async run(generation: number): Promise<void> {
    this.running = true;
    let next = this.take();
    while (next !== null) {
      const { item, sound: making } = next;
      const sound = await making;
      if (generation !== this.generation) return;
      // The following sentence is made while this one plays.
      next = this.take();
      if (sound !== null) {
        await this.play(sound).catch(() => undefined);
        if (generation !== this.generation) return;
      }
      this.played(item);
      next ??= this.take();
    }
    this.running = false;
    this.finished();
  }

  private take(): { item: Item; sound: Promise<Sound | null> } | null {
    const item = this.waiting.shift();
    if (item === undefined) return null;
    return { item, sound: this.make(item).catch(() => null) };
  }
}
