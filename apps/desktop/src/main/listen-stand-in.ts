import { readFileSync, writeFileSync } from 'node:fs';

/**
 * A stand-in for the microphone and the speech model, for the tests: they
 * cannot speak, so a run from source can be given lines to "hear" from a file.
 * What is read here still goes through the same checks as real text in
 * listening.ts. An installed app is never given the file (dev-switches.ts).
 */

/** How often the file is looked at while something is listening. */
const POLL_MS = 100;

export interface ListenStandIn {
  /**
   * The lines written since they were last read, without the blank ones. The
   * file is emptied when it held any; with `emptyAlways`, even when it held
   * only blank ones. A file that cannot be read gives nothing.
   */
  read(emptyAlways?: boolean): string[];
  /**
   * Hands over each line as it is written, for as long as `wanted` says so.
   * A new call takes the place of the one before.
   */
  poll(wanted: () => boolean, heard: (line: string) => void): void;
  stopPoll(): void;
}

export function createListenStandIn(file: string, pollMs: number = POLL_MS): ListenStandIn {
  let timer: ReturnType<typeof setInterval> | null = null;

  const standIn: ListenStandIn = {
    read(emptyAlways = false) {
      try {
        const lines = readFileSync(file, 'utf8')
          .split('\n')
          .filter((line) => line.trim() !== '');
        if (emptyAlways || lines.length > 0) writeFileSync(file, '');
        return lines;
      } catch {
        return [];
      }
    },
    poll(wanted, heard) {
      standIn.stopPoll();
      timer = setInterval(() => {
        if (!wanted()) return;
        for (const line of standIn.read()) heard(line);
      }, pollMs);
    },
    stopPoll() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
  return standIn;
}
