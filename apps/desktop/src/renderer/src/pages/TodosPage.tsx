import type { Todo } from '@assistant/protocol';
import { core } from '../lib/core';
import { formatDue } from '../lib/format';
import { useList } from '../lib/useList';
import { PageFrame } from './PageFrame';

export function TodosPage() {
  const list = useList<Todo>('todos', async () => (await core.call('todos.list', { status: 'all' })).todos);
  const open = list.items.filter((todo) => todo.status === 'open');
  const done = list.items.filter((todo) => todo.status === 'done');

  // Ticking a box is your own action; it goes straight to the core, not through the assistant.
  const toggle = (todo: Todo): void => {
    void core.call('todos.setDone', { id: todo.id, done: todo.status === 'open' }).catch(() => list.reload());
  };

  return (
    <PageFrame
      title="Todos"
      loading={list.loading}
      error={list.error}
      empty={list.items.length === 0 ? 'Nothing here yet. Ask the assistant to add something.' : null}
    >
      <TodoGroup heading={`Open (${open.length})`} todos={open} onToggle={toggle} />
      {done.length > 0 && <TodoGroup heading={`Done (${done.length})`} todos={done} onToggle={toggle} />}
    </PageFrame>
  );
}

function TodoGroup(props: { heading: string; todos: Todo[]; onToggle: (todo: Todo) => void }) {
  if (props.todos.length === 0) return null;
  return (
    <section className="mb-6">
      <h2 className="text-xs font-medium uppercase tracking-wide text-muted">{props.heading}</h2>
      <ul className="mt-2 rounded-lg border border-line" data-testid="todo-list">
        {props.todos.map((todo) => (
          <li key={todo.id} className="flex items-start gap-3 border-b border-line px-4 py-2.5 last:border-b-0">
            <input
              type="checkbox"
              checked={todo.status === 'done'}
              onChange={() => props.onToggle(todo)}
              aria-label={`Mark "${todo.title}" as ${todo.status === 'done' ? 'open' : 'done'}`}
              className="mt-0.5 h-4 w-4 accent-accent"
            />
            <div className="min-w-0 flex-1">
              <p className={`selectable ${todo.status === 'done' ? 'text-muted line-through' : ''}`}>{todo.title}</p>
              {todo.notes && <p className="selectable mt-0.5 text-muted">{todo.notes}</p>}
              <p className="mt-0.5 flex flex-wrap gap-x-3 text-[11px] text-muted">
                {todo.dueAt && <span>Due {formatDue(todo.dueAt)}</span>}
                {todo.priority !== 'normal' && (
                  <span className={todo.priority === 'high' ? 'text-warn' : ''}>{todo.priority} priority</span>
                )}
                {todo.tags.map((tag) => (
                  <span key={tag}>#{tag}</span>
                ))}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
