import { useEffect, useState, type FormEvent } from 'react';
import {
  LISTEN_LANGUAGES,
  LISTEN_WORDS_LIMIT,
  ListenWord,
  MODEL_VOICES,
  WAKE_PHRASE_LIMIT,
  type Appearance,
  type ClaudeAuthState,
  type HostSettings,
  type ListenLanguage,
  type ModelVoice,
} from '@assistant/protocol';
import { core, host } from '../lib/core';
import { errorMessage } from '../lib/format';
import { speaker, takeHostSettings, useSpeakingProblem, useVoices } from '../lib/speech';

/**
 * How the assistant signs in to Claude. A token can be saved or removed here
 * but is never shown again: the page only ever learns which kind is in use.
 */
export function ClaudeAccountSettings() {
  const [auth, setAuth] = useState<ClaudeAuthState | null>(null);
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    core.call('claude.auth.get', {}).then(setAuth, (cause: unknown) => setError(errorMessage(cause)));
  }, []);

  const save = (event: FormEvent): void => {
    event.preventDefault();
    const value = token.trim();
    if (!value) return;
    setError(null);
    core
      .call('claude.auth.setToken', { token: value })
      .then((state) => {
        setAuth(state);
        setToken('');
      })
      .catch((cause: unknown) => setError(errorMessage(cause)));
  };

  const remove = (): void => {
    setError(null);
    core.call('claude.auth.clearToken', {}).then(setAuth, (cause: unknown) => setError(errorMessage(cause)));
  };

  return (
    <section className="mt-8" aria-labelledby="claude-heading">
      <h2 id="claude-heading" className="section-title">
        Claude account
      </h2>
      <div className="sheet mt-2" data-testid="claude-account">
        <p data-testid="claude-auth-mode">
          {auth === null
            ? 'Checking…'
            : auth.mode === 'token'
              ? 'Using a sign-in of its own, kept by this app.'
              : 'Using the Claude Code sign-in already on this Mac.'}
        </p>
        <p className="meta mt-1">
          To give the assistant a sign-in of its own, run <code>claude setup-token</code> in Terminal and paste the
          result here. It is stored encrypted and never shown again.
        </p>
        <form onSubmit={save} className="mt-3 flex items-center gap-2.5" aria-label="Claude sign-in">
          <input
            type="password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste a token…"
            aria-label="Claude token"
            className="field min-w-0 flex-1"
          />
          <button
            type="submit"
            disabled={token.trim().length === 0}
            className="btn btn-primary"
          >
            Save
          </button>
          {auth?.mode === 'token' && (
            <button type="button" onClick={remove} className="btn">
              Remove token
            </button>
          )}
        </form>
        {error && (
          <p className="mt-2 text-bad" role="alert">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}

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
function VoiceSettings({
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

/** The words as they are typed: one a line or with commas between, without the empty ones. */
const typedWords = (text: string): string[] =>
  text
    .split(/[,\n]/)
    .map((word) => word.trim())
    .filter((word) => word !== '');

/**
 * Names and words the speech model is told to expect (D-115). They are yours
 * alone: the screen says where else names come from, and that nothing from
 * the calendar or from files is used.
 */
function ListenWordsSettings({
  settings,
  change,
}: {
  settings: HostSettings | null;
  change: (request: Promise<HostSettings>) => void;
}) {
  const saved = (settings?.listenWords ?? []).join(', ');
  const [text, setText] = useState(saved);
  useEffect(() => setText(saved), [saved]);
  const words = typedWords(text);
  const changed = words.join(', ') !== saved;
  const tooMany = words.length > LISTEN_WORDS_LIMIT;
  // Said here before saving, so a refused word is named rather than only refused.
  const refused = words.find((word) => !ListenWord.safeParse(word).success);
  const problem =
    refused !== undefined
      ? `"${refused.slice(0, 40)}" cannot be used. A name is two to forty letters, with spaces, hyphens and apostrophes.`
      : tooMany
        ? `That is ${words.length} words. ${LISTEN_WORDS_LIMIT} is the most.`
        : null;

  return (
    <div className="row" data-testid="listen-words-settings">
      <label htmlFor="listen-words">Names and words to listen for</label>
      <p className="meta mt-1">
        People, places and words you often say that are heard wrongly. Separate them with commas. Letters only, up to{' '}
        {LISTEN_WORDS_LIMIT}. The names on your birthdays list are added by themselves. Nothing from your calendar or
        files is used.
      </p>
      <form
        className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (changed && problem === null) change(host.call('host.settings.setSpeech', { listenWords: words }));
        }}
      >
        <textarea
          id="listen-words"
          value={text}
          onChange={(event) => setText(event.target.value)}
          disabled={settings === null}
          rows={2}
          maxLength={2500}
          className="field min-w-0 max-w-96 flex-1"
        />
        <button type="submit" disabled={!changed || problem !== null} className="btn">
          Save
        </button>
      </form>
      {problem !== null && (
        <p className="mt-2 text-bad" role="alert" data-testid="listen-words-problem">
          {problem}
        </p>
      )}
    </div>
  );
}

/**
 * Approve by voice (D-137): the switch and what it costs, said plainly.
 * Switching it on is answered in a dialog from macOS, not here.
 */
function ApproveByVoiceSettings({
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

/**
 * Always listening (D-112): the switch, the wake phrase, and what it costs,
 * said plainly. Switching it on, or renaming the phrase while it is on, is
 * answered in a dialog from macOS, not here.
 */
function AlwaysListenSettings({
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
