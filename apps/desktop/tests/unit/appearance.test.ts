import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadAppearance, saveAppearance } from '../../src/main/appearance';

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'assistant-appearance-'));
  file = join(dir, 'preferences.json');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('saved appearance', () => {
  it('follows the system until a look is chosen', () => {
    expect(loadAppearance(file)).toBe('system');
  });

  it.each(['light', 'dark', 'system'] as const)('remembers %s', (choice) => {
    saveAppearance(file, choice);
    expect(loadAppearance(file)).toBe(choice);
  });

  it('keeps the last choice when it is changed', () => {
    saveAppearance(file, 'dark');
    saveAppearance(file, 'light');
    expect(loadAppearance(file)).toBe('light');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ appearance: 'light' });
  });

  it('leaves one file behind, readable only by its owner', () => {
    saveAppearance(file, 'dark');
    expect(readdirSync(dir)).toEqual(['preferences.json']);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it.each([
    ['nothing at all', ''],
    ['something that is not JSON', 'dark'],
    ['a look that does not exist', '{"appearance":"neon"}'],
    ['a value of the wrong kind', '{"appearance":1}'],
    ['no choice', '{}'],
    ['a list', '["dark"]'],
    ['null', 'null'],
  ])('falls back to the system when the file holds %s', (_what, contents) => {
    writeFileSync(file, contents);
    expect(loadAppearance(file)).toBe('system');
  });
});
