import type { z } from 'zod';
import type { CapabilityId } from '@assistant/protocol';
import type { ToolEffect } from '../security/policy';

/** What an approval card and the activity log show for one call. */
export interface ToolDescription {
  title: string;
  fields: Array<{ label: string; value: string }>;
}

/** Adjustments worked out from one call's arguments, such as the result of a path check. */
export interface ToolAssessment {
  /** The call targets something that is never allowed; the text explains why. */
  forbidden?: string;
  /** Overrides the tool's base risk for this call. */
  risk?: 0 | 1 | 2 | 3;
  effect?: ToolEffect;
  reasons?: string[];
  /** Offered as "always allow" when the call needs approval at its ordinary risk. */
  alwaysAllow?: { scopeKey: string; label: string };
}

/** What a tool is told about the request it runs in. */
export interface ToolRunContext {
  /** The request has read content from outside sources. */
  tainted: boolean;
  /** The user is at the app for this request. False for work done on a schedule. */
  attended: boolean;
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
  /**
   * False when the tool cannot work at the moment, for example because the
   * account it needs is not connected. It is then not offered to the model,
   * and a call to it anyway is answered with `unavailable`.
   */
  available?(): boolean;
  unavailable?: string;
  /**
   * Looks up whatever `assess` and `describe` need to know about the target,
   * such as the event about to be changed, so that an approval request shows
   * what is really there rather than what the model says is there. It may
   * read but must not change anything. It is skipped when the capability is
   * switched off, so nothing is fetched for an action that will be refused.
   */
  prepare?(input: z.output<Schema>): Promise<void>;
  /** Optional per-call assessment, run before the policy decision. */
  assess?(input: z.output<Schema>): ToolAssessment;
  /** Builds the human-readable description from validated arguments. Must not use model prose. */
  describe(input: z.output<Schema>): ToolDescription;
  /**
   * What to record in the activity log in place of the input, for tools whose
   * input is something the user must be able to erase completely.
   */
  logInput?(input: z.output<Schema>): unknown;
  execute(input: z.output<Schema>, context: ToolRunContext): Promise<unknown> | unknown;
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
