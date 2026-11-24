import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadAppearance, saveAppearance } from '../../src/main/appearance';
import { loadPreferences, savePreferences } from '../../src/main/preferences';

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'assistant-preferences-'));
  file = join(dir, 'preferences.json');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const onDisk = (): unknown => JSON.parse(readFileSync(file, 'utf8'));

describe('saved preferences', () => {
  it('writes only the settings that have been chosen', () => {
    savePreferences(file, { speakReplies: true });
    expect(onDisk()).toEqual({ speakReplies: true });
  });

  it('keeps the look when speech settings change, and the other way round', () => {
    saveAppearance(file, 'dark');
    savePreferences(file, { voice: 'Samantha', speechRate: 1.25 });
    saveAppearance(file, 'light');
    expect(onDisk()).toEqual({ appearance: 'light', voice: 'Samantha', speechRate: 1.25 });
    expect(loadAppearance(file)).toBe('light');
  });

  it('can set the voice back to the system default', () => {
    savePreferences(file, { voice: 'Samantha' });
    savePreferences(file, { voice: null });
    expect(loadPreferences(file)).toEqual({ voice: null });
  });

  it('ignores a setting it cannot understand and keeps the rest', () => {
    writeFileSync(
      file,
      JSON.stringify({ appearance: 'dark', speakReplies: 'yes', speechRate: 9, voice: '', planted: true }),
    );
    expect(loadPreferences(file)).toEqual({ appearance: 'dark' });
    savePreferences(file, { speakReplies: true });
    expect(onDisk()).toEqual({ appearance: 'dark', speakReplies: true });
  });

  it('keeps listening off unless it was switched on, in a language it knows', () => {
    writeFileSync(file, JSON.stringify({ listenInApp: 'true', listenLanguage: 'klingon' }));
    expect(loadPreferences(file)).toEqual({});
    savePreferences(file, { listenInApp: true, listenLanguage: 'ta' });
    expect(loadPreferences(file)).toEqual({ listenInApp: true, listenLanguage: 'ta' });
  });

  it('keeps the Mac voices unless the natural voice was chosen, with a voice that came with the app', () => {
    writeFileSync(file, JSON.stringify({ speaker: 'cloud', modelVoice: 'af_planted' }));
    expect(loadPreferences(file)).toEqual({});
    savePreferences(file, { speaker: 'model', modelVoice: 'bm_george' });
    expect(loadPreferences(file)).toEqual({ speaker: 'model', modelVoice: 'bm_george' });
    savePreferences(file, { speaker: 'mac' });
    expect(onDisk()).toEqual({ speaker: 'mac', modelVoice: 'bm_george' });
  });

  it.each([
    ['nothing at all', ''],
    ['something that is not JSON', 'dark'],
    ['a list', '["dark"]'],
    ['null', 'null'],
  ])('starts afresh when the file holds %s', (_what, contents) => {
    writeFileSync(file, contents);
    expect(loadPreferences(file)).toEqual({});
  });
});
