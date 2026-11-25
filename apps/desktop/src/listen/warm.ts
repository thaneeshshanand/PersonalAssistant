/**
 * Tells when a microphone that has just been opened is really giving sound.
 *
 * A Bluetooth headset gives nothing but zeros while it switches itself into
 * call mode: on AirPods, measured on 25 Nov 2026, between 0.4 and 1.2 seconds,
 * and what is said in that time never arrives. The first words after it were
 * often mis-heard too. So the page says it is listening only once sound has
 * arrived, and, where the microphone had to wake, a moment after that.
 *
 * Pure, with the time passed in, so it is tested without a microphone.
 */

/** A microphone silent for longer than this at the start had to wake. */
export const WAKING_MS = 200;
/** How long after its first sound a microphone that had to wake is given to settle. */
export const SETTLE_MS = 500;
/** A microphone that stays silent is not waited for any longer than this: it may simply be muted. */
export const GIVE_UP_MS = 3000;

export class Warmth {
  private opened: number | null = null;
  private firstSound: number | null = null;
  private warm = false;

  /** Takes the next frame of samples; true once the microphone is giving sound. */
  push(samples: Float32Array, now: number): boolean {
    if (this.warm) return true;
    this.opened ??= now;
    if (this.firstSound === null && samples.some((sample) => sample !== 0)) this.firstSound = now;
    if (this.firstSound === null) {
      this.warm = now - this.opened >= GIVE_UP_MS;
    } else {
      const woke = this.firstSound - this.opened > WAKING_MS;
      this.warm = !woke || now - this.firstSound >= SETTLE_MS;
    }
    return this.warm;
  }
}
