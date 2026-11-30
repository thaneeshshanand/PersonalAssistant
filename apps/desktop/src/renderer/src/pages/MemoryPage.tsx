import { useState, type FormEvent } from 'react';
import { MEMORY_ITEM_LIMIT, MemoryCategory, type MemoryItem } from '@assistant/protocol';
import { core } from '../lib/core';
import { errorMessage } from '../lib/format';
import { useList } from '../lib/useList';

const CATEGORY_LABELS: Record<MemoryCategory, string> = {
  preference: 'Preference',
  fact: 'Fact',
  person: 'Person',
  routine: 'Routine',
  other: 'Other',
};

/**
 * Everything the assistant keeps in mind about you between conversations.
 * Nothing is remembered anywhere else, and anything here can be corrected or
 * erased for good.
 */
export function MemoryPage() {
  const memory = useList<{ items: MemoryItem[]; removed: MemoryItem[] }>('memory', async () => [
    await core.call('memory.list', {}),
  ]);
  const [error, setError] = useState<string | null>(null);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const state = memory.items[0] ?? { items: [], removed: [] };
  const total = state.items.length + state.removed.length;

  const act = (action: Promise<unknown>): void => {
    setError(null);
    action.catch((cause: unknown) => setError(errorMessage(cause)));
  };

  return (
    <div className="page">
      <div className="flex items-start justify-between gap-4">
        <h1 className="page-title">Memory</h1>
        {total > 0 &&
          (confirmingClear ? (
            <span className="flex flex-wrap items-center justify-end gap-2.5">
              <span className="text-bad">Erase all {total} for good?</span>
              <button
                type="button"
                onClick={() => {
                  setConfirmingClear(false);
                  act(core.call('memory.clear', {}));
                }}
                className="btn btn-danger"
              >
                Yes, erase
              </button>
              <button
                type="button"
                onClick={() => setConfirmingClear(false)}
                className="btn"
              >
                Keep
              </button>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmingClear(true)}
              className="btn"
            >
              Erase everything
            </button>
          ))}
      </div>
      <p className="mt-3 text-muted">
        What the assistant keeps in mind about you between conversations. It sees these notes at the start of
        every conversation. Correct or erase anything here; to stop it remembering at all, switch Memory off under
        Permissions.
      </p>
      {(error ?? memory.error) && (
        <p className="mt-3 text-bad" role="alert">
          {error ?? memory.error}
        </p>
      )}

      <AddForm onError={(cause) => setError(errorMessage(cause))} />

      <section className="mt-7" aria-label="Remembered">
        <h2 className="section-title">Remembered ({state.items.length})</h2>
        {state.items.length === 0 ? (
          <p className="mt-2 text-muted">
            Nothing yet. Tell the assistant something about yourself, or ask it to remember something.
          </p>
        ) : (
          <ul className="sheet mt-2" data-testid="memory-list">
            {state.items.map((item) => (
              <MemoryRow key={item.id} item={item} onAct={act} />
            ))}
          </ul>
        )}
      </section>

      {state.removed.length > 0 && (
        <section className="mt-7" aria-label="Taken out by the assistant">
          <h2 className="section-title">Taken out by the assistant ({state.removed.length})</h2>
          <p className="meta mt-1">
            The assistant no longer sees these. They stay here until you restore or erase them.
          </p>
          <ul className="sheet mt-2" data-testid="memory-removed">
            {state.removed.map((item) => (
              <li key={item.id} className="row flex items-center gap-3">
                <p className="selectable min-w-0 flex-1 text-muted line-through">{item.content}</p>
                <SmallButton onClick={() => act(core.call('memory.restore', { id: item.id }))}>Restore</SmallButton>
                <SmallButton onClick={() => act(core.call('memory.delete', { id: item.id }))}>Erase</SmallButton>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function AddForm({ onError }: { onError: (cause: unknown) => void }) {
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<MemoryCategory>('preference');

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const text = content.trim();
    if (!text) return;
    core
      .call('memory.add', { content: text, category })
      .then(() => setContent(''))
      .catch(onError);
  };

  return (
    <form onSubmit={submit} className="mt-5 flex items-center gap-2.5" aria-label="Add to memory">
      <input
        value={content}
        onChange={(event) => setContent(event.target.value)}
        maxLength={MEMORY_ITEM_LIMIT}
        placeholder="Add something for it to remember…"
        aria-label="Something to remember"
        className="field selectable min-w-0 flex-1"
      />
      <select
        value={category}
        onChange={(event) => setCategory(event.target.value as MemoryCategory)}
        aria-label="Kind"
        className="field"
      >
        {MemoryCategory.options.map((option) => (
          <option key={option} value={option}>
            {CATEGORY_LABELS[option]}
          </option>
        ))}
      </select>
      <button
        type="submit"
        disabled={content.trim().length === 0}
        className="btn btn-primary"
      >
        Add
      </button>
    </form>
  );
}

function MemoryRow({ item, onAct }: { item: MemoryItem; onAct: (action: Promise<unknown>) => void }) {
  const [draft, setDraft] = useState<string | null>(null);

  const save = (): void => {
    const text = draft?.trim() ?? '';
    setDraft(null);
    if (text && text !== item.content) onAct(core.call('memory.update', { id: item.id, content: text }));
  };

  return (
    <li className="row" data-testid="memory-item">
      <div className="flex items-start gap-3">
        {draft === null ? (
          <p className="selectable min-w-0 flex-1">{item.content}</p>
        ) : (
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') save();
              if (event.key === 'Escape') setDraft(null);
            }}
            maxLength={MEMORY_ITEM_LIMIT}
            autoFocus
            aria-label="Edit memory item"
            className="field field-sm selectable min-w-0 flex-1"
          />
        )}
        <div className="flex shrink-0 gap-2">
          {draft === null ? (
            <SmallButton onClick={() => setDraft(item.content)}>Edit</SmallButton>
          ) : (
            <SmallButton onClick={save}>Save</SmallButton>
          )}
          <SmallButton onClick={() => onAct(core.call('memory.delete', { id: item.id }))}>Erase</SmallButton>
        </div>
      </div>
      <p className="meta mt-0.5">
        {CATEGORY_LABELS[item.category]} · {item.source === 'assistant' ? 'saved by the assistant' : 'added by you'} ·{' '}
        {new Date(item.updatedAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}
        {item.afterOutsideContent && (
          <span className="text-warn"> · saved after reading outside content, with your approval</span>
        )}
      </p>
    </li>
  );
}

function SmallButton({ onClick, children }: { onClick: () => void; children: string }) {
  return (
    <button type="button" onClick={onClick} className="btn btn-sm">
      {children}
    </button>
  );
}
