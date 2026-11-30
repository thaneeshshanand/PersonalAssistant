import { useEffect, useState } from 'react';
import { WAKE_PHRASE_LIMIT, type HostSettings } from '@assistant/protocol';
import { host } from '../lib/core';

/**
 * Always listening (D-112): the switch, the wake phrase, and what it costs,
 * said plainly. Switching it on, or renaming the phrase while it is on, is
 * answered in a dialog from macOS, not here.
 */
export function AlwaysListenSettings({
  settings,
  change,
}: {
  settings: HostSettings | null;
  change: (request: Promise<HostSettings>) => void;
}) {
  const saved = settings?.wakePhrase ?? '';
  const [phrase, setPhrase] = useState(saved);
  useEffect(() => setPhrase(saved), [saved]);
  const listenInApp = settings?.listenInApp ?? false;
  const renamed = phrase.trim() !== '' && phrase.trim() !== saved;

  return (
    <div className="row" data-testid="always-listen-settings">
      <label className="flex items-center gap-3">
        <input
          type="checkbox"
          checked={settings?.alwaysListen ?? false}
          disabled={settings === null || !listenInApp}
          onChange={(event) => change(host.call('host.settings.setSpeech', { alwaysListen: event.target.checked }))}
        />
        <span>Always listen</span>
      </label>
      <p className="meta mt-1">
        {listenInApp
          ? `Say "${saved}" and what you want, even with the window closed. The microphone stays open while the assistant runs, and macOS shows its orange dot. Only what follows the name is used, and it stays on this Mac. Any voice that says the name counts as yours: small changes can be confirmed aloud, ${
              settings?.approveByVoice ? 'and anything bigger is read out in full and can be approved aloud too' : 'anything bigger needs a click'
            }.`
          : 'Switch on Listen in the app first.'}
      </p>
      <form
        className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (renamed) change(host.call('host.settings.setSpeech', { wakePhrase: phrase.trim() }));
        }}
      >
        <input
          value={phrase}
          onChange={(event) => setPhrase(event.target.value)}
          disabled={settings === null}
          maxLength={WAKE_PHRASE_LIMIT}
          aria-label="Wake name"
          className="field min-w-0 max-w-72"
          title="Two to four words, such as Hey Assistant"
        />
        <button type="submit" disabled={!renamed} className="btn">
          Use this name
        </button>
      </form>
    </div>
  );
}
