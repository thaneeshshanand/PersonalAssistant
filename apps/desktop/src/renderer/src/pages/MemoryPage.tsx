import { useState, type FormEvent } from 'react';
import { MemoryCategory, type MemoryItem } from '@assistant/protocol';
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
    <div className="mx-auto max-w-2xl px-10 py-8">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-lg font-semibold">Memory</h1>
        {total > 0 &&
          (confirmingClear ? (
            <span className="flex items-center gap-2">
              <span className="text-bad">Erase all {total} for good?</span>
              <button
                type="button"
                onClick={() => {
                  setConfirmingClear(false);
                  act(core.call('memory.clear', {}));
                }}
                className="rounded-md border border-bad px-2.5 py-1 font-medium text-bad"
              >
                Yes, erase
              </button>
              <button
                type="button"
                onClick={() => setConfirmingClear(false)}
                className="rounded-md border border-line px-2.5 py-1 hover:bg-line/50"
              >
                Keep
              </button>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmingClear(true)}
              className="rounded-md border border-line px-2.5 py-1 hover:bg-line/50"
            >
              Erase everything
            </button>
          ))}
      </div>
      <p className="mt-2 text-muted">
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

      <section className="mt-6" aria-label="Remembered">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted">Remembered ({state.items.length})</h2>
        {state.items.length === 0 ? (
          <p className="mt-2 text-muted">
            Nothing yet. Tell the assistant something about yourself, or ask it to remember something.
          </p>
        ) : (
          <ul className="mt-2 rounded-lg border border-line" data-testid="memory-list">
            {state.items.map((item) => (
              <MemoryRow key={item.id} item={item} onAct={act} />
            ))}
          </ul>
        )}
      </section>

      {state.removed.length > 0 && (
        <section className="mt-6" aria-label="Taken out by the assistant">
          <h2 className="text-xs font-medium uppercase tracking-wide text-muted">
            Taken out by the assistant ({state.removed.length})
          </h2>
          <p className="mt-1 text-[11px] text-muted">
            The assistant no longer sees these. They stay here until you restore or erase them.
          </p>
          <ul className="mt-2 rounded-lg border border-line" data-testid="memory-removed">
            {state.removed.map((item) => (
              <li key={item.id} className="flex items-center gap-3 border-b border-line px-4 py-2.5 last:border-b-0">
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
    <form onSubmit={submit} className="mt-5 flex items-center gap-2" aria-label="Add to memory">
      <input
        value={content}
        onChange={(event) => setContent(event.target.value)}
        maxLength={500}
        placeholder="Add something for it to remember…"
        aria-label="Something to remember"
        className="selectable min-w-0 flex-1 rounded-md border border-line bg-canvas px-2.5 py-1.5 outline-none focus:border-accent"
      />
      <select
        value={category}
        onChange={(event) => setCategory(event.target.value as MemoryCategory)}
        aria-label="Kind"
        className="rounded-md border border-line bg-canvas px-2 py-1.5"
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
        className="rounded-md bg-accent px-3 py-1.5 font-medium text-white disabled:opacity-40"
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
    <li className="border-b border-line px-4 py-2.5 last:border-b-0" data-testid="memory-item">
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
            maxLength={500}
            autoFocus
            aria-label="Edit memory item"
            className="selectable min-w-0 flex-1 rounded-md border border-accent bg-canvas px-2 py-1 outline-none"
          />
        )}
        <div className="flex shrink-0 gap-1.5">
          {draft === null ? (
            <SmallButton onClick={() => setDraft(item.content)}>Edit</SmallButton>
          ) : (
            <SmallButton onClick={save}>Save</SmallButton>
          )}
          <SmallButton onClick={() => onAct(core.call('memory.delete', { id: item.id }))}>Erase</SmallButton>
        </div>
      </div>
      <p className="mt-1 text-[11px] text-muted">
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
    <button type="button" onClick={onClick} className="rounded-md border border-line px-2 py-1 text-[12px] hover:bg-line/50">
      {children}
    </button>
  );
}
