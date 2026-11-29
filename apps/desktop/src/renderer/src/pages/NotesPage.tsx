import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Note, NoteSummary, Todo } from '@assistant/protocol';
import { core } from '../lib/core';
import { errorMessage, formatWhen } from '../lib/format';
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
        maxLength={200}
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
function Editor({ note, onSave, onCancel }: { note: NoteSummary; onSave: (change: NoteChange) => void; onCancel: () => void }) {
  const [loaded, setLoaded] = useState<Note | null>(null);
  // The note as it is now, when it changed elsewhere while this draft had changes of its own.
  const [newer, setNewer] = useState<Note | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [title, setTitle] = useState(note.title);
  const [body, setBody] = useState('');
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

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const text = title.trim();
    if (!text || !loaded) return;
    // Saving after being told the note changed keeps this text over the other.
    const base = newer ?? loaded;
    // Only what changed is sent.
    onSave({
      ...(text !== base.title ? { title: text } : {}),
      ...(body !== base.body ? { body } : {}),
      ifUpdatedAt: base.updatedAt,
    });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2.5" aria-label={`Note "${note.title}"`}>
      <input
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        maxLength={200}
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
          onChange={(event) => setBody(event.target.value)}
          maxLength={10_000}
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
      <div className="flex gap-2.5">
        <button type="submit" disabled={title.trim() === '' || !loaded} className="btn btn-primary">
          Save
        </button>
        <button type="button" onClick={onCancel} className="btn">
          Keep as it was
        </button>
      </div>
    </form>
  );
}
