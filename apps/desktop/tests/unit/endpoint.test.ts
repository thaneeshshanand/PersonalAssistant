import { describe, expect, it } from 'vitest';
import { Endpointer, loudness, type Stretch } from '../../src/listen/endpoint';

const FRAME_MS = 32;
const QUIET = -70;
const SPEECH = -25;
/** Frames lasting this many milliseconds, all at one loudness. */
const run = (ms: number, db: number): number[] => Array.from({ length: Math.round(ms / FRAME_MS) }, () => db);
/** Speech as a voice makes it: syllables with short dips between them. */
const talk = (ms: number): number[] => run(ms, SPEECH).map((db, i) => (i % 10 >= 8 ? -60 : db));
const feed = (endpointer: Endpointer, frames: number[]): Stretch[] =>
  frames.flatMap((db) => {
    const stretch = endpointer.push(db);
    return stretch ? [stretch] : [];
  });

describe('end of speech', () => {
  it('finds one stretch of speech between quiet', () => {
    const endpointer = new Endpointer({ frameMs: FRAME_MS });
    const found = feed(endpointer, [...run(1000, QUIET), ...run(3000, SPEECH), ...run(2000, QUIET)]);
    expect(found).toHaveLength(1);
    const [stretch] = found;
    expect(stretch!.start).toBe(31);
    expect(stretch!.end).toBe(31 + 94 - 1);
  });

  it('keeps a sentence whole across a pause shorter than the wait', () => {
    const endpointer = new Endpointer({ frameMs: FRAME_MS });
    const found = feed(endpointer, [
      ...run(500, QUIET),
      ...run(2000, SPEECH),
      ...run(900, QUIET),
      ...run(2000, SPEECH),
      ...run(2000, QUIET),
    ]);
    expect(found).toHaveLength(1);
  });

  it('ends speech only after the full wait', () => {
    const endpointer = new Endpointer({ frameMs: FRAME_MS, quietMs: 1200 });
    feed(endpointer, [...run(500, QUIET), ...run(1000, SPEECH)]);
    expect(feed(endpointer, run(1100, QUIET))).toEqual([]);
    expect(endpointer.speaking).toBe(true);
    expect(feed(endpointer, run(200, QUIET))).toHaveLength(1);
    expect(endpointer.speaking).toBe(false);
  });

  it('ignores a click or a cough', () => {
    const endpointer = new Endpointer({ frameMs: FRAME_MS });
    expect(feed(endpointer, [...run(500, QUIET), ...run(100, SPEECH), ...run(2000, QUIET)])).toEqual([]);
  });

  it('drops clicks that never last, however many, once an unbroken run is asked for', () => {
    // Key clicks: one loud frame, then quiet, again and again for six seconds.
    const typing = Array.from({ length: 190 }, (_, i) => (i % 4 === 0 ? SPEECH : QUIET));
    const frames = [...run(500, QUIET), ...typing, ...run(2000, QUIET)];
    // As it was: enough loud frames in all, so it passed for speech.
    expect(feed(new Endpointer({ frameMs: FRAME_MS }), frames)).toHaveLength(1);
    expect(feed(new Endpointer({ frameMs: FRAME_MS, minRunMs: 130 }), frames)).toEqual([]);
  });

  it('keeps a short word, and a sentence, when an unbroken run is asked for', () => {
    const word = new Endpointer({ frameMs: FRAME_MS, minSpeechMs: 150, minRunMs: 130 });
    expect(feed(word, [...run(500, QUIET), ...run(260, SPEECH), ...run(2000, QUIET)])).toHaveLength(1);
    const sentence = new Endpointer({ frameMs: FRAME_MS, minRunMs: 130 });
    expect(feed(sentence, [...run(500, QUIET), ...talk(3000), ...run(2000, QUIET)])).toHaveLength(1);
  });

  it('keeps hearing a voice that goes on for a long time', () => {
    const endpointer = new Endpointer({ frameMs: FRAME_MS, maxStretchMs: 600_000 });
    feed(endpointer, [...run(2000, QUIET), ...talk(120_000)]);
    expect(endpointer.speaking).toBe(true);
  });

  it('cuts long speech before the model would drop the rest', () => {
    const endpointer = new Endpointer({ frameMs: FRAME_MS, maxStretchMs: 25_000 });
    const found = feed(endpointer, [...run(500, QUIET), ...talk(60_000), ...run(2000, QUIET)]);
    expect(found.length).toBe(3);
    for (const stretch of found) expect((stretch.end - stretch.start + 1) * FRAME_MS).toBeLessThanOrEqual(25_000);
  });

  it('follows a noisy room, so steady noise is not taken for speech', () => {
    const endpointer = new Endpointer({ frameMs: FRAME_MS });
    // At most the first few seconds, before the room is known, count as speech.
    const noise = feed(endpointer, run(20_000, -40));
    expect(noise.length).toBeLessThanOrEqual(1);
    expect(endpointer.speaking).toBe(false);
    expect(feed(endpointer, run(20_000, -40))).toEqual([]);
    expect(feed(endpointer, [...run(1500, -15), ...run(2000, -40)])).toHaveLength(1);
  });

  it('never takes very quiet sound for speech, however quiet the room', () => {
    const endpointer = new Endpointer({ frameMs: FRAME_MS });
    expect(feed(endpointer, [...run(5000, -100), ...run(2000, -50), ...run(2000, -100)])).toEqual([]);
  });

  it('gives what was being said when listening stops mid-sentence', () => {
    const endpointer = new Endpointer({ frameMs: FRAME_MS });
    feed(endpointer, [...run(500, QUIET), ...run(1500, SPEECH)]);
    expect(endpointer.flush()).not.toBeNull();
    expect(endpointer.flush()).toBeNull();
  });

  it('treats a frame it cannot measure as quiet', () => {
    const endpointer = new Endpointer({ frameMs: FRAME_MS });
    expect(feed(endpointer, [Number.NaN, -Infinity, ...run(500, QUIET)])).toEqual([]);
    expect(endpointer.speaking).toBe(false);
  });

  it('measures loudness in decibels', () => {
    expect(loudness(new Float32Array(512).fill(1))).toBeCloseTo(0, 3);
    expect(loudness(new Float32Array(512).fill(0.1))).toBeCloseTo(-20, 3);
    expect(loudness(new Float32Array(0))).toBe(-Infinity);
  });
});
