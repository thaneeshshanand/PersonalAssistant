import { describe, expect, it } from 'vitest';
import { GIVE_UP_MS, SETTLE_MS, Warmth } from '../../src/listen/warm';

const silent = new Float32Array(512);
const sound = new Float32Array(512).fill(0.01);

describe('a microphone that has just been opened', () => {
  it('is ready at once when it gives sound from the first frame', () => {
    const warmth = new Warmth();
    expect(warmth.push(sound, 0)).toBe(true);
  });

  it('is not ready while it gives only zeros, as a headset does while it wakes', () => {
    const warmth = new Warmth();
    for (let now = 0; now <= 600; now += 32) expect(warmth.push(silent, now)).toBe(false);
  });

  it('is given a moment to settle after its first sound, if it had to wake', () => {
    const warmth = new Warmth();
    for (let now = 0; now < 600; now += 32) warmth.push(silent, now);
    expect(warmth.push(sound, 600)).toBe(false);
    expect(warmth.push(sound, 600 + SETTLE_MS - 1)).toBe(false);
    expect(warmth.push(sound, 600 + SETTLE_MS)).toBe(true);
    // Once ready it stays ready, whatever comes.
    expect(warmth.push(silent, 5000)).toBe(true);
  });

  it('is not waited for for ever when it stays silent', () => {
    const warmth = new Warmth();
    warmth.push(silent, 0);
    expect(warmth.push(silent, GIVE_UP_MS - 1)).toBe(false);
    expect(warmth.push(silent, GIVE_UP_MS)).toBe(true);
  });
});
