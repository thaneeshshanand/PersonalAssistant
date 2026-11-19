import type { CapabilityState, RiskTier } from '@assistant/protocol';

/**
 * The policy engine: a pure function from "what is being attempted, under
 * which settings" to allow, ask or deny. It has no side effects and reads
 * nothing but its input, so every rule here can be tested exhaustively.
 */

export type Decision = 'allow' | 'ask' | 'deny';

/**
 * read        looks at data, changes nothing
 * write       creates or changes data in a way that can be undone
 * destructive removes data or cannot be undone
 * outward     visible to, or sent to, someone other than the user
 */
export type ToolEffect = 'read' | 'write' | 'destructive' | 'outward';

/** More writes than this in one request counts as a bulk change. */
export const BULK_WRITE_THRESHOLD = 5;

export interface PolicyInput {
  tool: {
    name: string;
    capabilityLabel: string;
    effect: ToolEffect;
    /** Risk before any modifier. Tier 4 is reserved for hard denials. */
    baseRisk: 0 | 1 | 2 | 3;
  };
  capabilityState: CapabilityState;
  paused: boolean;
  run: {
    mode: 'interactive' | 'unattended';
    /** The turn has read content that did not come from the user. */
    tainted: boolean;
    /** Writes already performed in this turn. */
    writesSoFar: number;
  };
  /** The user previously chose "always allow" for exactly this kind of action. */
  hasSavedApproval: boolean;
}

export interface PolicyDecision {
  decision: Decision;
  risk: RiskTier;
  /** Plain-language explanations, shown to the user and recorded in the log. */
  reasons: string[];
}

export function decide(input: PolicyInput): PolicyDecision {
  const { tool, run } = input;

  if (input.paused) {
    return { decision: 'deny', risk: 4, reasons: ['The assistant is paused.'] };
  }
  if (input.capabilityState === 'off') {
    return {
      decision: 'deny',
      risk: 4,
      reasons: [`"${tool.capabilityLabel}" is switched off in Permissions.`],
    };
  }

  const reasons: string[] = [];
  let risk: number = tool.baseRisk;
  const changesSomething = tool.effect !== 'read';

  if (tool.effect === 'destructive') reasons.push('Removes data.');
  if (tool.effect === 'outward') reasons.push('Visible to other people.');

  if (changesSomething) {
    if (run.tainted) {
      risk += 1;
      reasons.push('This request has read content from outside sources.');
    }
    if (run.writesSoFar >= BULK_WRITE_THRESHOLD) {
      risk += 1;
      reasons.push(`More than ${BULK_WRITE_THRESHOLD} changes in one request.`);
    }
    if (run.mode === 'unattended') {
      risk += 1;
      reasons.push('Running unattended.');
    }
  }

  // Modifiers can raise an action to "always ask" but never forbid it outright.
  const tier = Math.min(risk, 3) as RiskTier;

  if (input.capabilityState === 'ask') {
    reasons.push(`"${tool.capabilityLabel}" is set to always ask.`);
    return { decision: 'ask', risk: tier, reasons };
  }
  if (tier <= 1) return { decision: 'allow', risk: tier, reasons };
  if (tier === 2 && input.hasSavedApproval) {
    return { decision: 'allow', risk: tier, reasons: [...reasons, 'Covered by a saved approval.'] };
  }
  if (reasons.length === 0) reasons.push('Changes existing data.');
  return { decision: 'ask', risk: tier, reasons };
}
