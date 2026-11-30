import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEV_SWITCHES, devSwitch } from '../../src/main/dev-switches';

const everySwitchSet = Object.fromEntries(DEV_SWITCHES.map((name) => [name, `/tmp/${name}`]));

describe('development and test switches', () => {
  it('gives an installed app nothing, whatever the environment holds', () => {
    for (const name of DEV_SWITCHES) {
      expect(devSwitch({ isPackaged: true }, name, everySwitchSet)).toBeUndefined();
    }
  });

  it('gives a run from source what the switch is set to, and nothing when it is not set', () => {
    for (const name of DEV_SWITCHES) {
      expect(devSwitch({ isPackaged: false }, name, everySwitchSet)).toBe(`/tmp/${name}`);
      expect(devSwitch({ isPackaged: false }, name, {})).toBeUndefined();
    }
  });

  it('reads the environment of this process when given no other', () => {
    const name = 'ASSISTANT_E2E_TICK_MS';
    const before = process.env[name];
    process.env[name] = '250';
    try {
      expect(devSwitch({ isPackaged: false }, name)).toBe('250');
      expect(devSwitch({ isPackaged: true }, name)).toBeUndefined();
    } finally {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    }
  });

  it('is the only place in the app that reads one of these switches from the environment', () => {
    const src = join(__dirname, '..', '..', 'src');
    const reads = /process\s*\.\s*env\s*(?:\[\s*['"`]ASSISTANT_|\.\s*ASSISTANT_)/;
    const named = new RegExp(`\\b(${DEV_SWITCHES.join('|')})\\b`);
    const offenders: string[] = [];
    const usedElsewhere = new Set<string>();
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx|mts)$/.test(entry.name) && relative(src, full) !== join('main', 'dev-switches.ts')) {
          const text = readFileSync(full, 'utf8');
          if (reads.test(text)) offenders.push(relative(src, full));
          for (const match of text.matchAll(new RegExp(named, 'g'))) usedElsewhere.add(match[1]!);
        }
      }
    };
    walk(src);
    expect(offenders).toEqual([]);
    // And every switch on the list is one the app really asks for, so the list cannot drift.
    expect([...usedElsewhere].sort()).toEqual([...DEV_SWITCHES].sort());
  });
});
