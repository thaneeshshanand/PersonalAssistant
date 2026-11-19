import type { z } from 'zod';
import type { CapabilityId } from '@assistant/protocol';
import type { ToolEffect } from '../security/policy';

/** What an approval card and the activity log show for one call. */
export interface ToolDescription {
  title: string;
  fields: Array<{ label: string; value: string }>;
}

/**
 * A tool is one narrow action with a strict input shape and a declaration of
 * what it touches. The declaration, not the model, decides how it is treated.
 */
export interface ToolDefinition<Schema extends z.ZodObject = z.ZodObject> {
  name: string;
  /** Shown to the model. */
  description: string;
  input: Schema;
  capability: CapabilityId;
  effect: ToolEffect;
  baseRisk: 0 | 1 | 2 | 3;
  /** True when the result can contain text written by someone other than the user. */
  returnsUntrusted: boolean;
  /** Builds the human-readable description from validated arguments. Must not use model prose. */
  describe(input: z.output<Schema>): ToolDescription;
  execute(input: z.output<Schema>): Promise<unknown> | unknown;
}

// Tools with different input shapes live in one registry.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool = ToolDefinition<any>;

export function defineTool<Schema extends z.ZodObject>(tool: ToolDefinition<Schema>): AnyTool {
  return tool;
}

/** A failure the model should hear about in plain words, such as "no todo with that id". */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolError';
  }
}
