import type { CapabilityId } from '@assistant/protocol';
import type { EngineTool } from '../engines/engine';
import type { AnyTool } from '../gateway/tool';
import type { Clock } from '../ports';
import type { AclStore } from '../security/acl';
import type { MemoryStore } from '../stores/memory';
import type { PromptContext } from './prompts';

/**
 * Gathers what the system prompt needs for one turn. `allowed` narrows it for
 * a scheduled task, which sees memory only if it was given that capability.
 */
export function promptContext(
  deps: { clock: Clock; acl: AclStore; memory: MemoryStore; promptNotes?: (() => string[]) | undefined },
  allowed?: ReadonlySet<CapabilityId>,
): PromptContext {
  const permitted = (id: CapabilityId): boolean => allowed === undefined || allowed.has(id);
  return {
    now: deps.clock.now(),
    switchedOff: deps.acl
      .list()
      .filter((capability) => capability.state === 'off')
      .map((capability) => capability.label),
    // Memory is put in front of the model only when it may be used freely.
    // Set to "ask", the model has to request it through a tool, which asks the user.
    memory: deps.acl.state('memory.read') === 'auto' && permitted('memory.read') ? deps.memory.forPrompt() : null,
    canSaveMemory: deps.acl.state('memory.write') !== 'off' && permitted('memory.write'),
    notes: deps.promptNotes?.() ?? [],
  };
}

/** What an engine is told about each tool it may ask for. Whether a call runs is the gateway's to decide. */
export function engineTools(tools: AnyTool[]): EngineTool[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input: tool.input,
    readOnly: tool.effect === 'read',
  }));
}
