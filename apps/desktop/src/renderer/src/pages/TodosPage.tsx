import { useState, type FormEvent } from 'react';
import { Priority, TODO_NOTES_LIMIT, TODO_TITLE_LIMIT, type Todo } from '@assistant/protocol';
import { core } from '../lib/core';
import { errorMessage, formatDue, fromLocalInput, toDateInput, toLocalInput } from '../lib/format';
import { useList } from '../lib/useList';
import { PageFrame } from './PageFrame';

const PRIORITY_LABELS: Record<Priority, string> = { low: 'Low priority', normal: 'Normal priority', high: 'High priority' };
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function TodosPage({ onOpenNote }: { onOpenNote: (id: string) => void }) {
  const list = useList<Todo>('todos', async () => (await core.call('todos.list', { status: 'all' })).todos);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const open = list.items.filter((todo) => todo.status === 'open');
  const done = list.items.filter((todo) => todo.status === 'done');

  // Everything here is your own action; it goes straight to the core, not through the assistant.
  const act = (action: Promise<unknown>): Promise<boolean> => {
    setError(null);
    return action.then(
      () => true,
      (cause: unknown) => {
        setError(errorMessage(cause));
        return false;
      },
    );
  };

  const rows = {
    editing,
    onToggle: (todo: Todo) => void act(core.call('todos.setDone', { id: todo.id, done: todo.status === 'open' })),
    onEdit: setEditing,
    onOpenNote,
    onRemove: (todo: Todo) => void act(core.call('todos.remove', { id: todo.id })),
    onSave: (todo: Todo, change: TodoChange) => {
      if (Object.keys(change).length === 0) return setEditing(null);
      void act(core.call('todos.update', { id: todo.id, ...change })).then((saved) => saved && setEditing(null));
    },
  };

  return (
    <PageFrame title="Todos" loading={list.loading} error={list.error} empty={null}>
      {error && (
        <p className="mb-3 text-bad" role="alert">
          {error}
        </p>
      )}
      <AddForm onAdd={(todo) => act(core.call('todos.add', todo))} />
      {list.items.length === 0 && <p className="mt-6 text-muted">Nothing here yet. Add something above, or ask the assistant.</p>}
      <TodoGroup heading={`Open (${open.length})`} todos={open} {...rows} />
      {done.length > 0 && <TodoGroup heading={`Done (${done.length})`} todos={done} {...rows} />}
    </PageFrame>
  );
}

/** The parts of a todo that were changed; null clears notes or the due date. */
interface TodoChange {
  title?: string;
  notes?: string | null;
  dueAt?: string | null;
  priority?: Priority;
  tags?: string[];
}

function AddForm({ onAdd }: { onAdd: (todo: { title: string; dueAt?: string; priority?: Priority }) => Promise<boolean> }) {
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [priority, setPriority] = useState<Priority>('normal');

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const text = title.trim();
    if (!text) return;
    void onAdd({ title: text, ...(due ? { dueAt: due } : {}), ...(priority !== 'normal' ? { priority } : {}) }).then((added) => {
      if (!added) return;
      setTitle('');
      setDue('');
      setPriority('normal');
    });
  };

  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2.5" aria-label="New todo">
      <input
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        maxLength={TODO_TITLE_LIMIT}
        placeholder="Something to do…"
        aria-label="Todo"
        className="field selectable min-w-0 flex-1 basis-60"
      />
      <input type="date" value={due} onChange={(event) => setDue(event.target.value)} aria-label="Due" className="field" />
      <PrioritySelect value={priority} onChange={setPriority} />
      <button type="submit" disabled={title.trim() === ''} className="btn btn-primary">
        Add
      </button>
    </form>
  );
}

function PrioritySelect({ value, onChange }: { value: Priority; onChange: (priority: Priority) => void }) {
  return (
    <select value={value} onChange={(event) => onChange(event.target.value as Priority)} aria-label="Priority" className="field">
      {Priority.options.map((option) => (
        <option key={option} value={option}>
          {PRIORITY_LABELS[option]}
        </option>
      ))}
    </select>
  );
}

function TodoGroup(props: {
  heading: string;
  todos: Todo[];
  editing: string | null;
  onToggle: (todo: Todo) => void;
  onEdit: (id: string | null) => void;
  onOpenNote: (id: string) => void;
  onRemove: (todo: Todo) => void;
  onSave: (todo: Todo, change: TodoChange) => void;
}) {
  if (props.todos.length === 0) return null;
  return (
    <section className="mt-7">
      <h2 className="section-title">{props.heading}</h2>
      <ul className="sheet mt-2" data-testid="todo-list">
        {props.todos.map((todo) =>
          props.editing === todo.id ? (
            <li key={todo.id} className="row">
              <EditForm todo={todo} onSave={(change) => props.onSave(todo, change)} onCancel={() => props.onEdit(null)} />
            </li>
          ) : (
            <li key={todo.id} className="row flex items-start gap-3">
              <input
                type="checkbox"
                checked={todo.status === 'done'}
                onChange={() => props.onToggle(todo)}
                aria-label={`Mark "${todo.title}" as ${todo.status === 'done' ? 'open' : 'done'}`}
                className="mt-px"
              />
              <div className="min-w-0 flex-1">
                <p className={`selectable ${todo.status === 'done' ? 'text-muted line-through' : ''}`}>{todo.title}</p>
                {todo.notes && <p className="selectable mt-0.5 text-muted">{todo.notes}</p>}
                {todo.note && (
                  // The todo holds only a link; the text lives in the note.
                  <button type="button" onClick={() => props.onOpenNote(todo.note!.id)} className="btn btn-sm mt-1">
                    Note: {todo.note.title}
                  </button>
                )}
                <p className="meta flex flex-wrap gap-x-3">
                  {todo.dueAt && <span>Due {formatDue(todo.dueAt)}</span>}
                  {todo.priority !== 'normal' && (
                    <span className={todo.priority === 'high' ? 'text-warn' : ''}>{todo.priority} priority</span>
                  )}
                  {todo.tags.map((tag) => (
                    <span key={tag}>#{tag}</span>
                  ))}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <button type="button" onClick={() => props.onEdit(todo.id)} className="btn btn-sm">
                  Edit
                </button>
                <button type="button" onClick={() => props.onRemove(todo)} className="btn btn-sm">
                  Remove
                </button>
              </div>
            </li>
          ),
        )}
      </ul>
    </section>
  );
}

function EditForm({ todo, onSave, onCancel }: { todo: Todo; onSave: (change: TodoChange) => void; onCancel: () => void }) {
  const timed = todo.dueAt !== null && !DATE_ONLY.test(todo.dueAt);
  const before = {
    day: todo.dueAt ? toDateInput(todo.dueAt) : '',
    time: timed ? toLocalInput(todo.dueAt!).slice(11) : '',
    tags: todo.tags.join(', '),
  };
  const [title, setTitle] = useState(todo.title);
  const [notes, setNotes] = useState(todo.notes ?? '');
  const [day, setDay] = useState(before.day);
  const [time, setTime] = useState(before.time);
  const [priority, setPriority] = useState(todo.priority);
  const [tags, setTags] = useState(before.tags);

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const text = title.trim();
    if (!text) return;
    const note = notes.trim();
    // A day alone is a calendar day; with a time it is an exact moment.
    const dueAt = day === '' ? null : time === '' ? day : fromLocalInput(`${day}T${time}`);
    // Only what changed is sent.
    onSave({
      ...(text !== todo.title ? { title: text } : {}),
      ...(note !== (todo.notes ?? '') ? { notes: note === '' ? null : note } : {}),
      ...(day !== before.day || time !== before.time ? { dueAt } : {}),
      ...(priority !== todo.priority ? { priority } : {}),
      ...(tags !== before.tags ? { tags: splitTags(tags) } : {}),
    });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2.5" aria-label={`Change "${todo.title}"`}>
      <input
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        maxLength={TODO_TITLE_LIMIT}
        autoFocus
        aria-label="Todo"
        className="field selectable"
      />
      <textarea
        value={notes}
        onChange={(event) => setNotes(event.target.value)}
        maxLength={TODO_NOTES_LIMIT}
        rows={2}
        placeholder="Notes"
        aria-label="Notes"
        className="field selectable"
      />
      <div className="flex flex-wrap items-center gap-2.5">
        <input type="date" value={day} onChange={(event) => setDay(event.target.value)} aria-label="Due" className="field" />
        <input
          type="time"
          value={time}
          onChange={(event) => setTime(event.target.value)}
          disabled={day === ''}
          aria-label="Due time"
          className="field"
        />
        <PrioritySelect value={priority} onChange={setPriority} />
        <input
          value={tags}
          onChange={(event) => setTags(event.target.value)}
          placeholder="Tags, with commas between"
          aria-label="Tags"
          className="field selectable min-w-0 flex-1 basis-40"
        />
      </div>
      <div className="flex gap-2.5">
        <button type="submit" disabled={title.trim() === ''} className="btn btn-primary">
          Save
        </button>
        <button type="button" onClick={onCancel} className="btn">
          Keep as it was
        </button>
      </div>
    </form>
  );
}

/** "home, #errands" as ['home', 'errands']. */
function splitTags(text: string): string[] {
  return [...new Set(text.split(',').map((tag) => tag.trim().replace(/^#/, '')).filter((tag) => tag !== ''))];
}
