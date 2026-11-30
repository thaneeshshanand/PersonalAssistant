import { useEffect, useRef, useState, type FormEvent } from 'react';
import { NOTE_BODY_LIMIT, NOTE_TITLE_LIMIT, type Note, type NoteSummary, type Todo } from '@assistant/protocol';
import { core, host } from '../lib/core';
import { useCoreEvent } from '../lib/events';
import { errorMessage, formatWhen } from '../lib/format';
import { noteEditor } from '../lib/noteEditor';
import { useSpeechSettings } from '../lib/speech';
import { useList } from '../lib/useList';
import { PageFrame } from './PageFrame';

/** The parts of a note that were changed. */
interface NoteChange {
  title?: string;
  body?: string;
  /** When the note last changed, as the editor saw it. */
  ifUpdatedAt: string;
}

/**
 * Your scratchpad: a few notes or lists, each with a name. `open` is the note
 * to show when the screen is reached from a todo that links to it.
 */
export function NotesPage({ open }: { open: string | null }) {
  const list = useList<NoteSummary>('notes', async () => (await core.call('notes.list', {})).notes);
  const todos = useList<Todo>('todos', async () => (await core.call('todos.list', { status: 'open' })).todos);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(open);
  const onTodos = new Set(todos.items.map((todo) => todo.note?.id));

  // Everything here is your own action; it goes straight to the core, not through the assistant.
  const act = <T,>(action: Promise<T>): Promise<T | null> => {
    setError(null);
    return action.catch((cause: unknown) => {
      setError(errorMessage(cause));
      return null;
    });
  };

  const onSave = (note: NoteSummary, change: NoteChange): void => {
    if (change.title === undefined && change.body === undefined) return setEditing(null);
    void act(core.call('notes.update', { id: note.id, ...change })).then((saved) => saved && setEditing(null));
  };

  return (
    <PageFrame title="Notes" loading={list.loading} error={list.error} empty={null}>
      {error && (
        <p className="mb-3 text-bad" role="alert">
          {error}
        </p>
      )}
      <AddForm
        onAdd={async (title) => {
          const note = await act(core.call('notes.add', { title }));
          // A new note opens at once, ready for its text.
          if (note) setEditing(note.id);
          return note !== null;
        }}
      />
      {list.items.length === 0 ? (
        <p className="mt-6 text-muted">
          No notes yet. Name one above, such as Grocery list, then write in it. A note can be put on your todos.
        </p>
      ) : (
        <ul className="sheet mt-7" data-tone="note" data-testid="note-list">
          {list.items.map((note) =>
            editing === note.id ? (
              <li key={note.id} className="row">
                <Editor note={note} onSave={(change) => onSave(note, change)} onCancel={() => setEditing(null)} />
              </li>
            ) : (
              <li key={note.id} className="row flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="selectable">{note.title}</p>
                  <p className="meta flex flex-wrap gap-x-3">
                    <span>Changed {formatWhen(note.updatedAt)}</span>
                    {onTodos.has(note.id) && <span>On your todos</span>}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap justify-end gap-2">
                  <button type="button" onClick={() => setEditing(note.id)} className="btn btn-sm">
                    Open
                  </button>
                  {!onTodos.has(note.id) && (
                    <button
                      type="button"
                      // The todo holds a link to the note, never a copy of its text.
                      onClick={() => void act(core.call('todos.add', { title: note.title, noteId: note.id }))}
                      className="btn btn-sm"
                    >
                      Add to todos
                    </button>
                  )}
                  <button type="button" onClick={() => void act(core.call('notes.remove', { id: note.id }))} className="btn btn-sm">
                    Remove
                  </button>
                </div>
              </li>
            ),
          )}
        </ul>
      )}
    </PageFrame>
  );
}

function AddForm({ onAdd }: { onAdd: (title: string) => Promise<boolean> }) {
  const [title, setTitle] = useState('');

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const text = title.trim();
    if (!text) return;
    void onAdd(text).then((added) => added && setTitle(''));
  };

  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2.5" aria-label="New note">
      <input
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        maxLength={NOTE_TITLE_LIMIT}
        placeholder="A name for the note…"
        aria-label="Note name"
        className="field selectable min-w-0 flex-1 basis-60"
      />
      <button type="submit" disabled={title.trim() === ''} className="btn btn-primary">
        Add
      </button>
    </form>
  );
}

/**
 * One note, open for reading and writing. The list holds no text, so it is
 * fetched here, and fetched again when the note changes elsewhere, as when the
 * assistant adds a line while it is open.
 */
/** What was heard, short enough for one line. */
const HEARD_SHOWN = 80;
const heardShort = (heard: string): string => {
  const text = heard.trim();
  return text.length > HEARD_SHOWN ? `${text.slice(0, HEARD_SHOWN)}…` : text;
};

function Editor({ note, onSave, onCancel }: { note: NoteSummary; onSave: (change: NoteChange) => void; onCancel: () => void }) {
  const [loaded, setLoaded] = useState<Note | null>(null);
  // The note as it is now, when it changed elsewhere while this draft had changes of its own.
  const [newer, setNewer] = useState<Note | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [title, setTitle] = useState(note.title);
  const [body, setBody] = useState('');
  const newerRef = useRef(newer);
  newerRef.current = newer;
  const draft = useRef({ loaded, title, body });
  draft.current = { loaded, title, body };

  const show = (full: Note): void => {
    setLoaded(full);
    setNewer(null);
    setTitle(full.title);
    setBody(full.body);
  };

  useEffect(() => {
    let current = true;
    core.call('notes.get', { id: note.id }).then(
      (full) => {
        if (!current) return;
        const was = draft.current;
        const untouched = !was.loaded || (was.title.trim() === was.loaded.title && was.body === was.loaded.body);
        // Your own unsaved words are never replaced without your say.
        if (untouched) show(full);
        else if (full.updatedAt !== was.loaded?.updatedAt) setNewer(full);
      },
      (cause: unknown) => current && setFailed(errorMessage(cause)),
    );
    return () => {
      current = false;
    };
  }, [note.id, note.updatedAt]);

  const save = (): void => {
    const { title: name, body: words } = draft.current;
    const text = name.trim();
    if (!text || !loaded) return;
    // Saving after being told the note changed keeps this text over the other.
    const base = newer ?? loaded;
    // Only what changed is sent.
    onSave({
      ...(text !== base.title ? { title: text } : {}),
      ...(words !== base.body ? { body: words } : {}),
      ifUpdatedAt: base.updatedAt,
    });
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    save();
  };

  // The rest of the window is told a note is open, and whether it holds unsaved words.
  useEffect(() => noteEditor.opened(), []);
  useEffect(() => {
    noteEditor.setUnsaved(loaded !== null && (title.trim() !== loaded.title || body !== loaded.body));
  }, [loaded, title, body]);

  // Dictation (D-129, D-130). Each stretch of speech and the text shown here go
  // to a model that can only answer with new text for this draft. Nothing is
  // stored until you save, by the button or, in always listening, by a fixed word.
  const { listenInApp, alwaysListen } = useSpeechSettings();
  const [dictating, setDictating] = useState(false);
  const [working, setWorking] = useState(0);
  const [hearing, setHearing] = useState(false);
  const [missed, setMissed] = useState<string | null>(null);
  const dictatingRef = useRef(false);
  /** Drafts as they were before each dictated change, for "scratch that". */
  const earlier = useRef<string[]>([]);
  /** Stretches are taken one at a time, in the order they were heard. */
  const queue = useRef<Promise<void>>(Promise.resolve());

  const write = (text: string): void => {
    // Kept here at once, so the next stretch starts from this text and not an older one.
    draft.current = { ...draft.current, body: text };
    setBody(text);
  };

  const take = (heard: string): void => {
    setWorking((count) => count + 1);
    queue.current = queue.current.then(async () => {
      try {
        const before = draft.current.body;
        const result = await core.call('notes.dictate', { id: note.id, draft: before, heard });
        setMissed(null);
        if (result.action === 'append' || result.action === 'rewrite') {
          earlier.current.push(before);
          write(result.text);
        } else if (result.action === 'undo') {
          const back = earlier.current.pop();
          if (back === undefined) setMissed('There is nothing dictated to take back.');
          else write(back);
        } else {
          // The words are shown, so that a fixed word the speech model wrote another way can be seen (D-135).
          setMissed(`Heard "${heardShort(heard)}" and did not understand it, so nothing was changed.`);
        }
      } catch (cause: unknown) {
        setMissed(errorMessage(cause));
      } finally {
        setWorking((count) => count - 1);
      }
    });
  };

  useCoreEvent('host.dictate.started', () => {
    if (!loaded) return;
    setMissed(null);
    // At once, not at the next drawing: the first words can be right behind this.
    dictatingRef.current = true;
    setDictating(true);
  });
  useCoreEvent('host.dictate.heard', ({ text }) => {
    if (dictatingRef.current) take(text);
  });
  useCoreEvent('host.dictate.ended', ({ outcome }) => {
    if (!dictatingRef.current) return;
    dictatingRef.current = false;
    setDictating(false);
    setHearing(false);
    // What was already heard is finished first; then the fixed word is followed.
    void queue.current.then(() => {
      if (outcome === 'discard') return onCancel();
      if (outcome !== 'save') return;
      // A spoken save never writes over a change you have not seen: that one is yours to press.
      if (newerRef.current) setMissed('Not saved: this note changed elsewhere. Look at both, then press Save.');
      else save();
    });
  });
  useCoreEvent('host.listen.state', (state) => setHearing(state.state === 'hearing'));
  // Closing the note ends dictation.
  useEffect(
    () => () => {
      if (dictatingRef.current) void host.call('host.dictate.stop', {}).catch(() => undefined);
    },
    [],
  );
  const toggleDictation = (): void => {
    setMissed(null);
    void host.call(dictating ? 'host.dictate.stop' : 'host.dictate.start', {}).catch((cause: unknown) => setMissed(errorMessage(cause)));
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2.5" aria-label={`Note "${note.title}"`}>
      <input
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        maxLength={NOTE_TITLE_LIMIT}
        aria-label="Note name"
        className="field selectable"
      />
      {failed ? (
        <p className="text-bad" role="alert">
          {failed}
        </p>
      ) : (
        <textarea
          value={body}
          onChange={(event) => write(event.target.value)}
          maxLength={NOTE_BODY_LIMIT}
          rows={10}
          autoFocus
          disabled={!loaded}
          placeholder={loaded ? 'Write here. One item on each line makes a list.' : 'Loading…'}
          aria-label="Note text"
          className="field selectable"
        />
      )}
      {newer && (
        <p className="meta flex flex-wrap items-center gap-x-3" role="status">
          <span>This note changed elsewhere. Saving keeps the text shown here instead.</span>
          <button type="button" onClick={() => show(newer)} className="btn btn-sm">
            Load the new text
          </button>
        </p>
      )}
      {dictating && (
        <p className="meta" role="status" data-testid="dictation-status">
          {working > 0
            ? 'Working on what you said.'
            : hearing
              ? 'Hearing you.'
              : alwaysListen
                ? 'Listening. Say save note or cancel to end. Nothing is stored until then.'
                : 'Listening. Press Stop dictating when you are done, then Save.'}
        </p>
      )}
      {missed && (
        <p className="meta" role="status" data-testid="dictation-missed">
          {missed}
        </p>
      )}
      <div className="flex flex-wrap gap-2.5">
        <button type="submit" disabled={title.trim() === '' || !loaded} className="btn btn-primary">
          Save
        </button>
        <button type="button" onClick={onCancel} className="btn">
          Keep as it was
        </button>
        {listenInApp && !failed && (
          <button type="button" onClick={toggleDictation} disabled={!loaded} aria-pressed={dictating} className="btn">
            {dictating ? 'Stop dictating' : 'Dictate'}
          </button>
        )}
      </div>
    </form>
  );
}
