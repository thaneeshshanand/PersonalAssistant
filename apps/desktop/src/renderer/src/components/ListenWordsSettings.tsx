import { useEffect, useState } from 'react';
import { LISTEN_WORDS_LIMIT, ListenWord, type HostSettings } from '@assistant/protocol';
import { host } from '../lib/core';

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
export function ListenWordsSettings({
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
