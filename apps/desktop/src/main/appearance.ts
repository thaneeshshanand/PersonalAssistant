import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Appearance } from '@assistant/protocol';

// The look chosen in Settings is kept in a small file in the app's own data
// folder, next to the rest of what the agent can never be given. It holds a
// preference, not a secret, so it is plain text.

/** The saved choice, or "system" when none has been saved or the file cannot be understood. */
export function loadAppearance(file: string): Appearance {
  try {
    const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
    const parsed = Appearance.safeParse((saved as { appearance?: unknown } | null)?.appearance);
    return parsed.success ? parsed.data : 'system';
  } catch {
    return 'system';
  }
}

/** Saves the choice. The file is written whole and swapped in, so it is never left half-written. */
export function saveAppearance(file: string, appearance: Appearance): void {
  const draft = `${file}.tmp`;
  writeFileSync(draft, `${JSON.stringify({ appearance }, null, 2)}\n`, { mode: 0o600 });
  renameSync(draft, file);
}
