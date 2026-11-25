import { describe, expect, it } from 'vitest';
import { Cutter, type Cut } from '../../src/listen/cut';

const FRAME = 512;
const FRAME_MS = 32;
/** Frames lasting this many milliseconds, every sample at one level. */
const run = (ms: number, level: number): Float32Array[] =>
  Array.from({ length: Math.round(ms / FRAME_MS) }, () => new Float32Array(FRAME).fill(level));
const QUIET = 0.0001;
const SPEECH = 0.1;
const feed = (cutter: Cutter, frames: Float32Array[]): Cut[] =>
  frames.flatMap((frame) => {
    const cut = cutter.take(frame);
    return cut ? [cut] : [];
  });

describe('cutting sound into stretches', () => {
  it('keeps a margin of sound either side of the speech', () => {
    const cutter = new Cutter({ frameMs: FRAME_MS, marginFrames: 6 });
    const cuts = feed(cutter, [...run(1000, QUIET), ...run(2000, SPEECH), ...run(2000, QUIET)]);
    expect(cuts).toHaveLength(1);
    const speech = Math.round(2000 / FRAME_MS);
    expect(cuts[0]!.audio.length).toBe((speech + 12) * FRAME);
    // The margin is the room's quiet, the middle is the speech.
    expect(cuts[0]!.audio[0]).toBeCloseTo(QUIET);
    expect(cuts[0]!.audio[6 * FRAME]).toBeCloseTo(SPEECH);
    expect(cuts[0]!.audio.at(-1)).toBeCloseTo(QUIET);
  });

  it('keeps as much before the speech as the margin asks for', () => {
    const wide = feed(new Cutter({ frameMs: FRAME_MS, marginFrames: 14 }), [...run(1000, QUIET), ...run(2000, SPEECH), ...run(2000, QUIET)]);
    const speech = Math.round(2000 / FRAME_MS);
    expect(wide[0]!.audio.length).toBe((speech + 28) * FRAME);
  });

  it('holds no sound between stretches beyond the margin', () => {
    const cutter = new Cutter({ frameMs: FRAME_MS, marginFrames: 6 });
    feed(cutter, run(60_000, QUIET));
    const cuts = feed(cutter, [...run(1000, SPEECH), ...run(2000, QUIET)]);
    expect(cuts[0]!.audio.length).toBe((Math.round(1000 / FRAME_MS) + 12) * FRAME);
  });

  it('hands over an open stretch when listening is stopped', () => {
    const cutter = new Cutter({ frameMs: FRAME_MS });
    expect(feed(cutter, [...run(500, QUIET), ...run(1000, SPEECH)])).toHaveLength(0);
    expect(cutter.speaking).toBe(true);
    expect(cutter.flush()?.audio.length).toBeGreaterThan(0);
    expect(cutter.speaking).toBe(false);
  });
});
