import type { AuditLog } from '../security/audit';
import type { MemoryStore } from '../stores/memory';
import { userLog, type Area } from './handlers';
import { direct } from './refusing';

/**
 * The log records that memory changed, never what it said, so that erasing an
 * item leaves no copy of it behind.
 */
export function memoryHandlers(deps: { memory: MemoryStore; audit: AuditLog }): Area<'memory'> {
  const { memory } = deps;
  const log = userLog(deps.audit);
  return {
    'memory.list': () => ({ items: memory.active(), removed: memory.removed() }),
    'memory.add': ({ content, category }) => {
      const item = direct(() => memory.save({ content, category, source: 'user' }));
      log('user.memory', { action: 'added an item' });
      return item;
    },
    'memory.update': ({ id, content }) => {
      const item = direct(() => memory.update(id, content));
      log('user.memory', { action: 'edited an item' });
      return item;
    },
    'memory.delete': ({ id }) => {
      if (memory.erase(id)) log('user.memory', { action: 'erased an item' });
      return null;
    },
    'memory.restore': ({ id }) => {
      const item = direct(() => memory.restore(id));
      log('user.memory', { action: 'restored an item' });
      return item;
    },
    'memory.clear': () => {
      const erased = memory.eraseAll();
      log('user.memory', { action: 'erased everything', count: erased });
      return { erased };
    },
  };
}
