import {
  LISTEN_LANGUAGES,
  MODEL_VOICES,
  type HostSettings,
  type ListenLanguage,
  type ModelVoice,
} from '@assistant/protocol';
import { host } from '../lib/core';
import { speaker, useSpeakingProblem, useVoices } from '../lib/speech';
import { AlwaysListenSettings } from './AlwaysListenSettings';
import { ApproveByVoiceSettings } from './ApproveByVoiceSettings';
import { ListenWordsSettings } from './ListenWordsSettings';

/** Paces for reading aloud, by name rather than by number. */
const SPEEDS: Array<{ value: number; label: string }> = [
  { value: 0.8, label: 'Slower' },
  { value: 1, label: 'Normal' },
  { value: 1.25, label: 'Faster' },
  { value: 1.5, label: 'Fastest' },
];

const SAMPLE = 'This is how replies will sound.';

/** Who reads replies: the voice model that came with the app, or the Mac's own voices. */
const READERS: Array<{ value: HostSettings['speaker']; label: string }> = [
  { value: 'model', label: 'Natural voice' },
  { value: 'mac', label: 'Mac voices' },
];

/** Whether replies are read aloud, by whom, and in which voice. */
export function VoiceSettings({
  settings,
  change,
}: {
  settings: HostSettings | null;
  change: (request: Promise<HostSettings>) => void;
}) {
  const voices = useVoices();
  const problem = useSpeakingProblem();
  const sorted = [...voices].sort((a, b) => a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name));
  // A voice that is no longer on this Mac shows as the default, which is what will speak.
  const chosen = voices.some((voice) => voice.voiceURI === settings?.voice) ? (settings?.voice ?? '') : '';
  const natural = settings?.speaker === 'model';

  return (
    <section className="mt-8" aria-labelledby="voice-heading">
      <h2 id="voice-heading" className="section-title">
        Voice
      </h2>
      <div className="sheet mt-2 py-0.5" data-testid="voice-settings">
        <div className="row">
          <label className="flex items-center gap-3">
            <input
              type="checkbox"
              checked={settings?.speakReplies ?? false}
              disabled={settings === null}
              onChange={(event) => change(host.call('host.settings.setSpeech', { speakReplies: event.target.checked }))}
            />
            <span>Speak replies</span>
          </label>
          <p className="meta mt-1">
            {natural
              ? 'Replies are read aloud by a voice model that came with the app and runs on this Mac. It reads English; other languages are read by the Mac voices. Code and link addresses are left out.'
              : "Replies are read aloud by the Mac's own voices, on this Mac. Code and link addresses are left out."}
          </p>
          {natural && problem === 'model' && (
            <p className="mt-2 text-bad" role="alert" data-testid="voice-problem">
              The natural voice could not start, so the Mac voices are reading instead. Choose Natural voice again to
              try once more.
            </p>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2.5">
            <div role="radiogroup" aria-label="Reader" className="seg" data-testid="speaker">
              {READERS.map((option) => {
                const selected = (settings?.speaker ?? 'mac') === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={settings === null}
                    onClick={() => {
                      if (selected) return;
                      speaker.cancel();
                      speaker.clearProblem();
                      change(host.call('host.settings.setSpeech', { speaker: option.value }));
                    }}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
            {natural ? (
              <select
                value={settings?.modelVoice ?? 'af_heart'}
                disabled={settings === null}
                onChange={(event) =>
                  change(host.call('host.settings.setSpeech', { modelVoice: event.target.value as ModelVoice }))
                }
                aria-label="Voice"
                className="field min-w-0 max-w-72"
              >
                {Object.entries(MODEL_VOICES).map(([name, label]) => (
                  <option key={name} value={name}>
                    {label}
                  </option>
                ))}
              </select>
            ) : (
              <select
                value={chosen}
                disabled={settings === null}
                onChange={(event) =>
                  change(host.call('host.settings.setSpeech', { voice: event.target.value === '' ? null : event.target.value }))
                }
                aria-label="Voice"
                className="field min-w-0 max-w-72"
              >
                <option value="">System voice</option>
                {sorted.map((voice) => (
                  <option key={voice.voiceURI} value={voice.voiceURI}>
                    {voice.name}, {voice.lang}
                  </option>
                ))}
              </select>
            )}
            <div role="radiogroup" aria-label="Speed" className="seg" data-testid="speech-rate">
              {SPEEDS.map((option) => {
                const selected = settings?.speechRate === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={settings === null}
                    onClick={() => !selected && change(host.call('host.settings.setSpeech', { speechRate: option.value }))}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className="btn"
              disabled={settings === null}
              onClick={() => {
                if (settings === null) return;
                speaker.cancel();
                speaker.say([SAMPLE], settings);
              }}
            >
              Try it
            </button>
          </div>
          <p className="meta mt-3">
            macOS Dictation also works in the message box: press the dictation key, then send what you said. It is
            switched on in System Settings, Keyboard.
          </p>
        </div>
        <div className="row" data-testid="reminder-settings">
          <label className="flex items-center gap-3">
            <input
              type="checkbox"
              checked={settings?.readReminders ?? true}
              disabled={settings === null}
              onChange={(event) => change(host.call('host.settings.setSpeech', { readReminders: event.target.checked }))}
            />
            <span>Read reminders aloud</span>
          </label>
          <p className="meta mt-1">
            A reminder that comes due shows a card on top of your other apps and plays a chime. With this on, it is
            then read aloud in the voice chosen above. Nothing is read while the assistant is paused.
          </p>
        </div>
        <div className="row" data-testid="listen-settings">
          <label className="flex items-center gap-3">
            <input
              type="checkbox"
              checked={settings?.listenInApp ?? false}
              disabled={settings === null}
              onChange={(event) => change(host.call('host.settings.setSpeech', { listenInApp: event.target.checked }))}
            />
            <span>Listen in the app</span>
          </label>
          <p className="meta mt-1">
            A microphone in the chat turns what you say into text on this Mac. The sound is never kept or sent
            anywhere. macOS asks once for the microphone.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2.5">
            <select
              value={settings?.listenLanguage ?? 'en'}
              disabled={settings === null}
              onChange={(event) =>
                change(host.call('host.settings.setSpeech', { listenLanguage: event.target.value as ListenLanguage }))
              }
              aria-label="Language you speak"
              className="field min-w-0 max-w-72"
            >
              {Object.entries(LISTEN_LANGUAGES).map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="row" data-testid="interrupt-settings">
          <label className="flex items-center gap-3">
            <input
              type="checkbox"
              checked={settings?.interruptByVoice ?? true}
              disabled={settings === null || !settings.listenInApp}
              onChange={(event) =>
                change(host.call('host.settings.setSpeech', { interruptByVoice: event.target.checked }))
              }
            />
            <span>Say stop to interrupt</span>
          </label>
          <p className="meta mt-1">
            With always listening on, say stop, wait or no while a reply is read and it stops. Then say
            what you want. Only those words are heard while the assistant speaks. This works with the natural voice;
            a reply read by a Mac voice cannot be interrupted, because the microphone would hear it.
          </p>
        </div>
        <ListenWordsSettings settings={settings} change={change} />
        <AlwaysListenSettings settings={settings} change={change} />
        <ApproveByVoiceSettings settings={settings} change={change} />
      </div>
    </section>
  );
}
