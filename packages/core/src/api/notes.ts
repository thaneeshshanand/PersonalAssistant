import { RpcError } from '@assistant/protocol';
import type { Dictation } from '../notes/dictation';
import type { AclStore } from '../security/acl';
import type { AuditLog } from '../security/audit';
import type { NoteStore } from '../stores/notes';
import { userLog, type Area } from './handlers';
import { direct } from './refusing';

/** The log names the note and what was done, never its text (D-116, D-127). */
export function noteHandlers(deps: {
  notes: NoteStore;
  dictation: Dictation;
  acl: AclStore;
  audit: AuditLog;
}): Area<'notes'> {
  const { notes, dictation, acl } = deps;
  const log = userLog(deps.audit);
  return {
    'notes.list': () => ({ notes: notes.list() }),
    'notes.get': ({ id }) => direct(() => notes.get(id)),
    'notes.add': (input) => {
      const note = direct(() => notes.add(input));
      log('user.note', { id: note.id, action: 'added', title: note.title });
      return note;
    },
    'notes.update': ({ id, ifUpdatedAt, ...patch }) => {
      const note = direct(() => notes.update(id, patch, ifUpdatedAt));
      log('user.note', { id, action: 'changed', title: note.title });
      return note;
    },
    // The model here has no tools and stores nothing: its answer is a draft for the screen (D-129).
    'notes.dictate': async ({ id, draft, heard }) => {
      const title = direct(() => notes.get(id).title);
      if (acl.paused()) throw new RpcError('refused', 'The assistant is paused.');
      if (!dictation.ready()) throw new RpcError('refused', 'No model is connected to take dictation.');
      const result = await dictation.take({ draft, heard });
      log('user.note', { id, action: 'dictated', title, heard: heard.length, result: result.action });
      return result;
    },
    'notes.remove': ({ id }) => {
      const { body: _body, ...note } = direct(() => notes.remove(id));
      log('user.note', { id, action: 'removed', title: note.title });
      return note;
    },
  };
}
