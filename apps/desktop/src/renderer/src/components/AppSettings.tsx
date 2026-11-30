import { useEffect, useState } from 'react';
import { type Appearance, type HostSettings } from '@assistant/protocol';
import { host } from '../lib/core';
import { errorMessage } from '../lib/format';
import { takeHostSettings } from '../lib/speech';
import { VoiceSettings } from './VoiceSettings';

/** The looks the window can wear, by the names they have in this app. */
const APPEARANCES: Array<{ value: Appearance; label: string; hint: string }> = [
  { value: 'system', label: 'Match macOS', hint: 'Light when your Mac is in light mode, dark when it is in dark mode' },
  { value: 'light', label: 'Whiteboard', hint: 'Always the light look' },
  { value: 'dark', label: 'Chalkboard', hint: 'Always the dark look' },
];

/** Settings of the app itself rather than the assistant. */
export function AppSettings() {
  const [settings, setSettings] = useState<HostSettings | null>(null);
  const [error, setError] = useState<string | null>(null);

  const take = (next: HostSettings): void => {
    setSettings(next);
    // The chat reads replies aloud by these, so it hears of every change.
    takeHostSettings(next);
  };

  useEffect(() => {
    host.call('host.settings.get', {}).then(take, (cause: unknown) => setError(errorMessage(cause)));
  }, []);

  const change = (request: Promise<HostSettings>): void => {
    setError(null);
    request.then(take, (cause: unknown) => setError(errorMessage(cause)));
  };

  return (
    <>
      <section className="mt-8" aria-labelledby="app-heading">
        <h2 id="app-heading" className="section-title">
          App
        </h2>
        <div className="sheet mt-2 py-0.5" data-testid="app-settings">
          <div className="row flex flex-wrap items-center gap-x-5 gap-y-2">
            <div className="min-w-0 flex-1 basis-60">
              <p>Appearance</p>
              <p className="meta">
                Whiteboard is the light look and Chalkboard the dark one. Match macOS wears whichever your Mac is in.
              </p>
            </div>
            <div role="radiogroup" aria-label="Appearance" className="seg" data-testid="appearance">
              {APPEARANCES.map((option) => {
                const selected = settings?.appearance === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    title={option.hint}
                    disabled={settings === null}
                    onClick={() =>
                      !selected && change(host.call('host.settings.setAppearance', { appearance: option.value }))
                    }
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="row">
            <label className="flex items-center gap-3">
              <input
                type="checkbox"
                checked={settings?.startAtLogin ?? false}
                disabled={settings === null || !settings.packaged}
                onChange={(event) =>
                  change(host.call('host.settings.setStartAtLogin', { enabled: event.target.checked }))
                }
              />
              <span>Start at login</span>
            </label>
            <p className="meta mt-1">
              {settings !== null && !settings.packaged
                ? 'Available once the app is installed. This copy is running from source.'
                : 'Opens quietly in the menu bar when you log in, so reminders and scheduled tasks are not missed.'}
            </p>
          </div>
          {error && (
            <div className="row">
              <p className="text-bad" role="alert">
                {error}
              </p>
            </div>
          )}
        </div>
      </section>
      <VoiceSettings settings={settings} change={change} />
    </>
  );
}
