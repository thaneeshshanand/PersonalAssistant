import type { Appearance } from '@assistant/protocol';
import { loadPreferences, savePreferences } from './preferences';

// The look chosen in Settings, kept with the app's other preferences.

/** The saved choice, or "system" when none has been saved or the file cannot be understood. */
export function loadAppearance(file: string): Appearance {
  return loadPreferences(file).appearance ?? 'system';
}

/** Saves the choice, leaving the other preferences as they are. */
export function saveAppearance(file: string, appearance: Appearance): void {
  savePreferences(file, { appearance });
}
