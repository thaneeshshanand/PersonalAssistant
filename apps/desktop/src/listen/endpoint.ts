/**
 * Finds where speech starts and ends in a stream of loudness frames, so that
 * each stretch of speech can be turned into text on its own.
 *
 * A frame counts as speech when it is well above the room's quiet. Speech
 * ends after a run of quiet frames. The wait is long because people pause
 * inside a sentence about as long as between sentences (measured on the
 * owner's voice, D-103); a short wait cut sentences in half and caused errors
 * of its own. A stretch is also cut before it reaches the model's 30-second
 * window, which would otherwise silently drop the rest.
 */

export interface EndpointOptions {
  /** Length of one frame in milliseconds. */
  frameMs: number;
  /** Quiet after speech that ends a stretch. */
  quietMs?: number;
  /** Speech shorter than this is a cough or a click, not words. */
  minSpeechMs?: number;
  /**
   * A stretch must hold loud sound unbroken for this long somewhere in it.
   * Key clicks are loud for an instant each, and many of them add up to
   * `minSpeechMs` without one ever lasting; a spoken syllable lasts (D-134).
   */
  minRunMs?: number;
  /** A stretch is cut here even if speech goes on. */
  maxStretchMs?: number;
  /** How far above the room's quiet a frame must be, in decibels. */
  aboveQuietDb?: number;
  /** Frames quieter than this are never speech, however quiet the room. */
  floorDb?: number;
}

/** Frame indexes, inclusive, of one stretch of speech. */
export interface Stretch {
  start: number;
  end: number;
}

export const QUIET_MS = 1200;
export const MIN_SPEECH_MS = 300;
/** Off until it has been measured on the owner's typing and voice (D-134). */
export const MIN_RUN_MS = 0;
export const MAX_STRETCH_MS = 25_000;

export class Endpointer {
  private readonly quietFrames: number;
  private readonly minSpeechFrames: number;
  private readonly minRunFrames: number;
  private readonly maxStretchFrames: number;
  private readonly aboveQuietDb: number;
  private readonly floorDb: number;
  /** The room's quiet, in decibels. */
  private room = -60;
  private index = -1;
  private start: number | null = null;
  private lastLoud = 0;
  private loudFrames = 0;
  /** Loud frames in a row up to this one, and the longest such run in the stretch. */
  private run = 0;
  private longestRun = 0;

  constructor(options: EndpointOptions) {
    const frames = (ms: number): number => Math.max(1, Math.round(ms / options.frameMs));
    this.quietFrames = frames(options.quietMs ?? QUIET_MS);
    this.minSpeechFrames = frames(options.minSpeechMs ?? MIN_SPEECH_MS);
    this.minRunFrames = frames(options.minRunMs ?? MIN_RUN_MS);
    this.maxStretchFrames = frames(options.maxStretchMs ?? MAX_STRETCH_MS);
    this.aboveQuietDb = options.aboveQuietDb ?? 15;
    this.floorDb = options.floorDb ?? -45;
  }

  /** True while a stretch of speech is open. */
  get speaking(): boolean {
    return this.start !== null;
  }

  /** Takes the next frame's loudness and returns a stretch when one has just ended. */
  push(db: number): Stretch | null {
    this.index += 1;
    const loud = Number.isFinite(db) && db > Math.max(this.room + this.aboveQuietDb, this.floorDb);
    // The room's quiet drops quickly to anything quieter and creeps up slowly,
    // so steady noise stops counting as speech after a few seconds while a
    // speaking voice stays well above it.
    if (Number.isFinite(db)) this.room += db < this.room ? (db - this.room) * 0.1 : Math.min(db - this.room, 0.02);
    if (this.start === null) {
      if (!loud) return null;
      this.start = this.index;
      this.lastLoud = this.index;
      this.loudFrames = 1;
      this.run = 1;
      this.longestRun = 1;
      return null;
    }
    if (loud) {
      this.lastLoud = this.index;
      this.loudFrames += 1;
      this.run += 1;
      this.longestRun = Math.max(this.longestRun, this.run);
    } else {
      this.run = 0;
    }
    if (this.index - this.start + 1 >= this.maxStretchFrames) return this.close(this.index);
    if (this.index - this.lastLoud >= this.quietFrames) return this.close(this.lastLoud);
    return null;
  }

  /** Ends any open stretch, as when listening is stopped. */
  flush(): Stretch | null {
    return this.start === null ? null : this.close(this.lastLoud);
  }

  private close(end: number): Stretch | null {
    const stretch = { start: this.start ?? end, end };
    const enough = this.loudFrames >= this.minSpeechFrames && this.longestRun >= this.minRunFrames;
    this.start = null;
    this.loudFrames = 0;
    this.run = 0;
    this.longestRun = 0;
    return enough ? stretch : null;
  }
}

/** Loudness of one frame of samples between -1 and 1, in decibels. */
export function loudness(samples: Float32Array): number {
  if (samples.length === 0) return -Infinity;
  let sum = 0;
  for (const value of samples) sum += value * value;
  return 10 * Math.log10(sum / samples.length + 1e-12);
}
