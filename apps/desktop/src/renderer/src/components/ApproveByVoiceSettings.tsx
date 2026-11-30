import { type HostSettings } from '@assistant/protocol';
import { host } from '../lib/core';

/**
 * Approve by voice (D-137): the switch and what it costs, said plainly.
 * Switching it on is answered in a dialog from macOS, not here.
 */
export function ApproveByVoiceSettings({
  settings,
  change,
}: {
  settings: HostSettings | null;
  change: (request: Promise<HostSettings>) => void;
}) {
  const alwaysListen = settings?.alwaysListen ?? false;
  return (
    <div className="row" data-testid="approve-by-voice-settings">
      <label className="flex items-center gap-3">
        <input
          type="checkbox"
          checked={settings?.approveByVoice ?? false}
          disabled={settings === null || !alwaysListen}
          onChange={(event) => change(host.call('host.settings.setSpeech', { approveByVoice: event.target.checked }))}
        />
        <span>Approve by voice</span>
      </label>
      <p className="meta mt-1">
        {alwaysListen
          ? 'A request that would wait for a click is read out in full instead, and a spoken yes approves it. Any voice that says the name and then yes counts as yours, for bigger changes too, such as removing something or changing your calendar. A request the second check finds dangerous still needs a click.'
          : 'Switch on Always listen first.'}
      </p>
    </div>
  );
}
