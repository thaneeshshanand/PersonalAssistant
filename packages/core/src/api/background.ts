import type { ScheduledTask } from '@assistant/protocol';
import type { TaskService } from '../agent/tasks';
import type { ToolGateway } from '../gateway/gateway';
import type { Scheduler } from '../scheduler/scheduler';
import type { AuditLog } from '../security/audit';
import type { InboxStore } from '../security/inbox';
import { userLog, type Area } from './handlers';

/** How many of a task's past runs are listed when the screen does not say. */
const DEFAULT_RUNS_LISTED = 20;

/** Scheduled tasks, what they left for approval, and when background work may run. */
export function backgroundHandlers(deps: {
  tasks: TaskService;
  inbox: InboxStore;
  scheduler: Scheduler;
  gateway: ToolGateway;
  audit: AuditLog;
}): Area<'tasks'> & Area<'inbox'> & Area<'background'> {
  const { tasks, inbox, scheduler, gateway } = deps;
  const log = userLog(deps.audit);
  const logSaved = (task: ScheduledTask): void =>
    log('task.saved', {
      task: task.name,
      schedule: task.schedule,
      capabilities: task.capabilities,
      enabled: task.enabled,
    });
  /** Inbox items being carried out, so a double click cannot run one twice. */
  const resolving = new Set<string>();

  return {
    'tasks.list': () => ({ tasks: tasks.list() }),
    'tasks.save': (params) => {
      const task = tasks.save(params);
      logSaved(task);
      return task;
    },
    'tasks.delete': ({ id }) => {
      const task = tasks.remove(id);
      log('task.deleted', { task: task.name });
      return null;
    },
    'tasks.restoreBriefing': () => {
      const task = tasks.restoreBriefing();
      logSaved(task);
      return task;
    },
    'tasks.runNow': ({ id }) => ({ runId: tasks.runNow(id) }),
    'tasks.runs': ({ taskId, limit }) => ({ runs: tasks.runs(taskId, limit ?? DEFAULT_RUNS_LISTED) }),

    'inbox.list': () => ({ actions: inbox.list() }),
    'inbox.resolve': async ({ id, decision }) => {
      const stored = inbox.find(id);
      if (!stored || resolving.has(id)) return { outcome: 'gone' as const, detail: null };
      if (decision === 'deny') {
        inbox.resolve(id, 'denied', null);
        log('inbox.denied', { tool: stored.tool, task: stored.taskName });
        return { outcome: 'denied' as const, detail: null };
      }
      resolving.add(id);
      try {
        const result = await gateway.executeApproved(stored);
        if (result.executed) {
          inbox.resolve(id, 'executed', null);
          return { outcome: 'executed' as const, detail: null };
        }
        // It stays in the inbox: the user can fix what blocked it and approve again, or decline it.
        return { outcome: 'failed' as const, detail: result.detail };
      } finally {
        resolving.delete(id);
      }
    },

    'background.get': () => scheduler.settings(),
    'background.set': (settings) => {
      const saved = scheduler.saveSettings(settings);
      log('background.changed', { ...saved });
      return saved;
    },
  };
}
