import type { ChatService } from '../agent/chat';
import type { TaskService } from '../agent/tasks';
import type { FolderPicker } from '../ports';
import type { AclStore } from '../security/acl';
import type { ApprovalBroker } from '../security/approvals';
import type { AuditLog } from '../security/audit';
import type { RuleStore } from '../security/rules';
import type { FolderStore } from '../stores/folders';
import { userLog, type Area } from './handlers';
import { sharing } from './refusing';

/**
 * The agent's own controls: what it may do, which folders it may reach, the
 * approvals waiting for a click, the standing ones, and Pause. These are
 * requests from a client only. None is a tool, which is what keeps the agent
 * from approving its own actions or widening its own permissions.
 */
export function permissionHandlers(deps: {
  acl: AclStore;
  approvals: ApprovalBroker;
  rules: RuleStore;
  folders: FolderStore;
  /** The host's folder chooser: a folder path comes from nowhere else. */
  picker: FolderPicker;
  home: string;
  chat: ChatService;
  tasks: TaskService;
  audit: AuditLog;
  /** Tells clients that this kind of data changed. */
  changed(kind: 'rules' | 'folders' | 'permissions'): void;
  /** Tells clients the assistant was paused or resumed. */
  pausedChanged(paused: boolean): void;
}): Area<'approvals'> & Area<'rules'> & Area<'folders'> & Area<'permissions'> & Area<'agent'> {
  const { acl, approvals, rules, folders, picker, home, chat, tasks, changed } = deps;
  const log = userLog(deps.audit);
  return {
    'approvals.pending': () => ({ approvals: approvals.pending() }),
    'approvals.resolve': ({ id, decision }) => ({ resolved: approvals.resolve(id, decision) }),
    'rules.list': () => ({ rules: rules.list() }),
    'rules.revoke': ({ id }) => {
      const rule = rules.revoke(id);
      if (rule) {
        log('rule.revoked', { tool: rule.tool, label: rule.label });
        changed('rules');
      }
      return null;
    },

    'folders.list': () => ({ workspace: folders.workspace(), grants: folders.grants() }),
    'folders.chooseWorkspace': async () => {
      const picked = await picker.pick({
        title: 'Choose the workspace folder for the assistant',
        startIn: folders.workspace()?.path ?? home,
      });
      if (picked === null) return { workspace: null };
      const workspace = sharing(() => folders.setWorkspace(picked));
      log('folder.workspace', { path: workspace.path });
      changed('folders');
      return { workspace };
    },
    'folders.grant': async ({ mode, expiresInDays }) => {
      const picked = await picker.pick({ title: 'Choose a folder to share with the assistant', startIn: home });
      if (picked === null) return { grant: null };
      const grant = sharing(() => folders.grant(picked, mode, expiresInDays));
      log('folder.granted', { path: grant.path, mode: grant.mode, expiresAt: grant.expiresAt });
      changed('folders');
      return { grant };
    },
    'folders.revoke': ({ id }) => {
      const revoked = folders.revoke(id);
      if (revoked) {
        log('folder.revoked', { path: revoked.path });
        changed('folders');
      }
      return null;
    },

    'permissions.list': () => ({ capabilities: acl.list(), paused: acl.paused() }),
    'permissions.set': ({ id, state }) => {
      const previous = acl.state(id);
      const capability = acl.setState(id, state);
      log('permission.changed', { capability: id, label: capability.label, from: previous, to: state });
      changed('permissions');
      return capability;
    },
    'agent.setPaused': ({ paused }) => {
      acl.setPaused(paused);
      if (paused) {
        chat.cancelAll();
        tasks.cancelAll();
      }
      log(paused ? 'agent.paused' : 'agent.resumed', {});
      deps.pausedChanged(paused);
      return { paused };
    },
  };
}
