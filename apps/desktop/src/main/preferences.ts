import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Appearance, SpeechSettings } from '@assistant/protocol';

// The app's own settings are kept in a small file in its data folder, next to
// the rest of what the agent can never be given. They are preferences, not
// secrets, so the file is plain text. Only settings that have been chosen are
// written; the rest keep their defaults.

const FIELDS = { appearance: Appearance, ...SpeechSettings.shape };

export type Preferences = Partial<{ appearance: Appearance } & SpeechSettings>;

/**
 * What has been saved. Each setting is checked on its own: one that cannot be
 * understood is treated as never chosen, and the others still count.
 */
export function loadPreferences(file: string): Preferences {
  let saved: unknown;
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
  if (saved === null || typeof saved !== 'object' || Array.isArray(saved)) return {};
  const found: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(FIELDS)) {
    if (!Object.hasOwn(saved, key)) continue;
    const parsed = schema.safeParse((saved as Record<string, unknown>)[key]);
    if (parsed.success) found[key] = parsed.data;
  }
  return found as Preferences;
}

/** Saves a change. The file is written whole and swapped in, so it is never left half-written. */
export function savePreferences(file: string, change: Preferences): void {
  const next = { ...loadPreferences(file), ...change };
  const draft = `${file}.tmp`;
  writeFileSync(draft, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  renameSync(draft, file);
}
