import type { AuditLog } from '../security/audit';
import type { TodoStore } from '../stores/todos';
import { userLog, type Area } from './handlers';
import { direct } from './refusing';

export function todoHandlers(deps: { todos: TodoStore; audit: AuditLog }): Area<'todos'> {
  const { todos } = deps;
  const log = userLog(deps.audit);
  return {
    'todos.list': ({ status: filter }) => ({ todos: todos.list({ status: filter ?? 'all' }) }),
    'todos.setDone': ({ id, done }) => {
      const todo = direct(() => todos.update(id, { status: done ? 'done' : 'open' }));
      log('user.todo', { id, action: done ? 'marked done' : 'reopened', title: todo.title });
      return todo;
    },
    'todos.add': (input) => {
      const todo = direct(() => todos.add(input));
      log('user.todo', { id: todo.id, action: 'added', title: todo.title });
      return todo;
    },
    'todos.update': ({ id, ...patch }) => {
      const todo = direct(() => todos.update(id, patch));
      log('user.todo', { id, action: 'changed', title: todo.title });
      return todo;
    },
    'todos.remove': ({ id }) => {
      const todo = direct(() => todos.remove(id));
      log('user.todo', { id, action: 'removed', title: todo.title });
      return todo;
    },
  };
}
