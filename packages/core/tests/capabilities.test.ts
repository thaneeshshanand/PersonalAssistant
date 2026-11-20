import { describe, expect, it } from 'vitest';
import { CapabilityId } from '@assistant/protocol';
import { CAPABILITIES, holdsPrivateContent, type CapabilityInfo } from '../src/security/capabilities';

// Checked by the type check, not at run time: leaving the declaration out must
// not compile. If it ever becomes optional, the line below stops being an
// error and the type check fails here.
// @ts-expect-error a capability has to say whether it brings private content
const undeclared: CapabilityInfo = {
  id: 'todos.read',
  group: 'Tasks & reminders',
  label: 'Todos: read',
  description: 'See the items on your todo list.',
  risk: 'low',
  defaultState: 'auto',
};
void undeclared;

describe('capabilities', () => {
  it('describes every capability the protocol names, once each', () => {
    expect(CAPABILITIES.map((capability) => capability.id).sort()).toEqual([...CapabilityId.options].sort());
  });

  // This list decides which model providers may be sent what. A capability
  // whose tools return content the user keeps outside this app belongs on it,
  // and putting one on or taking one off is a decision to write down.
  it('counts the calendar and files as private content, and nothing else', () => {
    expect(CapabilityId.options.filter(holdsPrivateContent).sort()).toEqual([
      'calendar.delete',
      'calendar.invite',
      'calendar.read',
      'calendar.write',
      'files.delete',
      'files.read',
      'files.write',
    ]);
  });

  it('answers from what each capability declares', () => {
    for (const capability of CAPABILITIES) {
      expect(holdsPrivateContent(capability.id), capability.id).toBe(capability.privateContent);
    }
  });

  it('treats a capability it does not know as private', () => {
    expect(holdsPrivateContent('email.read' as CapabilityId)).toBe(true);
  });
});
