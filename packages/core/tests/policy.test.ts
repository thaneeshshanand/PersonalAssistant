import { describe, expect, it } from 'vitest';
import { BULK_WRITE_THRESHOLD, decide, type PolicyInput, type ToolEffect } from '../src/security/policy';

function input(overrides: {
  effect?: ToolEffect;
  baseRisk?: 0 | 1 | 2 | 3;
  capabilityState?: PolicyInput['capabilityState'];
  paused?: boolean;
  mode?: 'interactive' | 'unattended';
  tainted?: boolean;
  writesSoFar?: number;
  hasSavedApproval?: boolean;
}): PolicyInput {
  return {
    tool: {
      name: 'tool',
      capabilityLabel: 'Todos: add and change',
      effect: overrides.effect ?? 'write',
      baseRisk: overrides.baseRisk ?? 1,
    },
    capabilityState: overrides.capabilityState ?? 'auto',
    paused: overrides.paused ?? false,
    run: {
      mode: overrides.mode ?? 'interactive',
      tainted: overrides.tainted ?? false,
      writesSoFar: overrides.writesSoFar ?? 0,
    },
    hasSavedApproval: overrides.hasSavedApproval ?? false,
  };
}

describe('policy: hard denials', () => {
  it('denies everything while paused, including reads', () => {
    expect(decide(input({ paused: true, effect: 'read', baseRisk: 0 }))).toMatchObject({
      decision: 'deny',
      risk: 4,
    });
  });

  it('denies a capability that is switched off and names it', () => {
    const result = decide(input({ capabilityState: 'off' }));
    expect(result.decision).toBe('deny');
    expect(result.reasons.join(' ')).toContain('Todos: add and change');
  });

  it('is not swayed by a saved approval when the capability is off', () => {
    expect(decide(input({ capabilityState: 'off', hasSavedApproval: true })).decision).toBe('deny');
  });
});

describe('policy: risk tiers', () => {
  it('lets reads and low-risk writes run', () => {
    expect(decide(input({ effect: 'read', baseRisk: 0 }))).toMatchObject({ decision: 'allow', risk: 0 });
    expect(decide(input({ effect: 'write', baseRisk: 1 }))).toMatchObject({ decision: 'allow', risk: 1 });
  });

  it('asks for medium risk, unless the user saved an approval for it', () => {
    expect(decide(input({ baseRisk: 2 }))).toMatchObject({ decision: 'ask', risk: 2 });
    expect(decide(input({ baseRisk: 2, hasSavedApproval: true }))).toMatchObject({
      decision: 'allow',
      risk: 2,
    });
  });

  it('always asks for high risk, even with a saved approval', () => {
    expect(decide(input({ baseRisk: 3, effect: 'destructive', hasSavedApproval: true }))).toMatchObject({
      decision: 'ask',
      risk: 3,
    });
  });

  it('asks for everything when the capability is set to ask, including reads', () => {
    expect(decide(input({ capabilityState: 'ask', effect: 'read', baseRisk: 0 })).decision).toBe('ask');
    expect(decide(input({ capabilityState: 'ask', baseRisk: 1, hasSavedApproval: true })).decision).toBe(
      'ask',
    );
  });
});

describe('policy: modifiers', () => {
  it('raises a write by one tier after outside content was read', () => {
    const result = decide(input({ tainted: true }));
    expect(result).toMatchObject({ decision: 'ask', risk: 2 });
    expect(result.reasons.join(' ')).toContain('outside sources');
  });

  it('raises a write by one tier once the bulk threshold is reached', () => {
    expect(decide(input({ writesSoFar: BULK_WRITE_THRESHOLD - 1 })).decision).toBe('allow');
    expect(decide(input({ writesSoFar: BULK_WRITE_THRESHOLD }))).toMatchObject({ decision: 'ask', risk: 2 });
  });

  it('raises a write by one tier when running unattended', () => {
    expect(decide(input({ mode: 'unattended' }))).toMatchObject({ decision: 'ask', risk: 2 });
  });

  it('stacks modifiers up to "always ask" but never into a denial', () => {
    const result = decide(
      input({ tainted: true, writesSoFar: 99, mode: 'unattended', hasSavedApproval: true }),
    );
    expect(result).toMatchObject({ decision: 'ask', risk: 3 });
  });

  it('leaves reads alone', () => {
    const result = decide(
      input({ effect: 'read', baseRisk: 0, tainted: true, writesSoFar: 99, mode: 'unattended' }),
    );
    expect(result).toMatchObject({ decision: 'allow', risk: 0 });
  });
});

describe('policy: invariants over every combination', () => {
  const effects: ToolEffect[] = ['read', 'write', 'destructive', 'outward'];
  const risks = [0, 1, 2, 3] as const;
  const states = ['off', 'ask', 'auto'] as const;
  const flags = [false, true];

  it('holds for all inputs', () => {
    let checked = 0;
    for (const effect of effects)
      for (const baseRisk of risks)
        for (const capabilityState of states)
          for (const paused of flags)
            for (const tainted of flags)
              for (const unattended of flags)
                for (const hasSavedApproval of flags)
                  for (const writesSoFar of [0, BULK_WRITE_THRESHOLD]) {
                    const result = decide(
                      input({
                        effect,
                        baseRisk,
                        capabilityState,
                        paused,
                        tainted,
                        mode: unattended ? 'unattended' : 'interactive',
                        hasSavedApproval,
                        writesSoFar,
                      }),
                    );
                    checked += 1;
                    // Off or paused always wins.
                    if (paused || capabilityState === 'off') expect(result.decision).toBe('deny');
                    // High risk is never waved through.
                    if (result.risk >= 3) expect(result.decision).not.toBe('allow');
                    // "Always ask" is never waved through either.
                    if (capabilityState === 'ask' && !paused) expect(result.decision).toBe('ask');
                    // Risk only ever goes up from the tool's own tier.
                    if (result.decision !== 'deny') expect(result.risk).toBeGreaterThanOrEqual(baseRisk);
                    // Asking and denying always come with an explanation.
                    if (result.decision !== 'allow') expect(result.reasons.length).toBeGreaterThan(0);
                  }
    expect(checked).toBe(4 * 4 * 3 * 2 * 2 * 2 * 2 * 2);
  });
});

describe('policy: forbidden targets and saved approvals', () => {
  const forbidden = (overrides: Parameters<typeof input>[0]): PolicyInput => {
    const base = input(overrides);
    return { ...base, tool: { ...base.tool, forbidden: 'That location is protected.' } };
  };

  it('denies a forbidden target outright, whatever else is true', () => {
    for (const overrides of [{}, { hasSavedApproval: true }, { capabilityState: 'ask' as const }, { effect: 'read' as const, baseRisk: 0 as const }]) {
      expect(decide(forbidden(overrides))).toMatchObject({
        decision: 'deny',
        risk: 4,
        reasons: ['That location is protected.'],
      });
    }
  });

  it('applies a saved approval only at the ordinary risk of the action', () => {
    // Medium by nature: covered.
    expect(decide(input({ baseRisk: 2, hasSavedApproval: true })).decision).toBe('allow');
    // Medium by nature but raised by outside content: asked again.
    expect(decide(input({ baseRisk: 2, hasSavedApproval: true, tainted: true }))).toMatchObject({
      decision: 'ask',
      risk: 3,
    });
    // Low by nature, raised to medium: a saved approval does not apply.
    expect(decide(input({ baseRisk: 1, hasSavedApproval: true, tainted: true }))).toMatchObject({
      decision: 'ask',
      risk: 2,
    });
    expect(decide(input({ baseRisk: 1, hasSavedApproval: true, writesSoFar: BULK_WRITE_THRESHOLD })).decision).toBe('ask');
    expect(decide(input({ baseRisk: 1, hasSavedApproval: true, mode: 'unattended' })).decision).toBe('ask');
  });

  it('offers "always allow" only for an unraised medium-risk ask', () => {
    expect(decide(input({ baseRisk: 2 })).canSaveApproval).toBe(true);
    expect(decide(input({ baseRisk: 3 })).canSaveApproval).toBe(false);
    expect(decide(input({ baseRisk: 1, tainted: true })).canSaveApproval).toBe(false);
    expect(decide(input({ baseRisk: 2, tainted: true })).canSaveApproval).toBe(false);
    expect(decide(input({ baseRisk: 2, capabilityState: 'ask' })).canSaveApproval).toBe(false);
    expect(decide(input({ baseRisk: 1 })).canSaveApproval).toBe(false);
  });
});
