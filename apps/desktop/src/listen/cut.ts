import { Endpointer, loudness, type EndpointOptions } from './endpoint';

/**
 * Cuts a stream of sound frames into stretches of speech, each with a little
 * sound either side so first and last syllables are kept. It holds only the
 * frames of the stretch under way and the margin before the next one.
 *
 * It is apart from the page so that the listening trial measures the same
 * cutting the app does.
 */

/** Frames kept either side of a stretch, about 190 ms at 32 ms a frame. */
export const MARGIN_FRAMES = 6;

export interface CutOptions extends EndpointOptions {
  /** Frames of sound kept before and after a stretch. */
  marginFrames?: number;
}

/** One stretch of speech, ready for the model. */
export interface Cut {
  audio: Float32Array;
  /** The stretch's first and last frames, counted from the first frame taken, without the margin. */
  start: number;
  end: number;
}

export class Cutter {
  /** Recent frames; `first` is the endpointer's number for frames[0]. */
  private frames: Float32Array[] = [];
  private first = 0;
  private readonly endpointer: Endpointer;
  private readonly margin: number;

  constructor(options: CutOptions) {
    this.endpointer = new Endpointer(options);
    this.margin = Math.max(0, Math.round(options.marginFrames ?? MARGIN_FRAMES));
  }

  /** True while a stretch of speech is open. */
  get speaking(): boolean {
    return this.endpointer.speaking;
  }

  /** Takes the next frame and returns a stretch when one has just ended. */
  take(samples: Float32Array): Cut | null {
    this.frames.push(samples);
    const stretch = this.endpointer.push(loudness(samples));
    if (stretch) return this.cut(stretch.start, stretch.end);
    if (!this.endpointer.speaking && this.frames.length > this.margin) {
      // Between stretches only the margin before the next one is kept.
      const drop = this.frames.length - this.margin;
      this.frames.splice(0, drop);
      this.first += drop;
    }
    return null;
  }

  /** Ends any open stretch, as when listening is stopped. */
  flush(): Cut | null {
    const stretch = this.endpointer.flush();
    return stretch ? this.cut(stretch.start, stretch.end) : null;
  }

  private cut(start: number, end: number): Cut | null {
    const from = Math.max(this.first, start - this.margin);
    const to = Math.min(this.first + this.frames.length - 1, end + this.margin);
    const pieces = this.frames.slice(from - this.first, to - this.first + 1);
    this.frames.splice(0, to - this.first + 1);
    this.first = to + 1;
    if (pieces.length === 0) return null;
    const audio = new Float32Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
    let at = 0;
    for (const piece of pieces) {
      audio.set(piece, at);
      at += piece.length;
    }
    return { audio, start, end };
  }
}
