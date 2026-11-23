import { describe, expect, it } from 'vitest';
import { forbiddenSwitch, hasSwitch, switchValue } from '../../src/main/startup-guard';

const app = '/Applications/Assistant.app/Contents/MacOS/Assistant';

describe('startup guard', () => {
  it('lets an ordinary launch through', () => {
    expect(forbiddenSwitch([app], { selfTest: false })).toBeNull();
    expect(forbiddenSwitch([app, '--user-data-dir=/tmp/x', '--lang=en'], { selfTest: false })).toBeNull();
    // A path that merely looks like a switch name is not one.
    expect(forbiddenSwitch([app, 'inspect', '/tmp/--inspect'], { selfTest: false })).toBeNull();
  });

  it.each([
    ['--inspect', 'inspect'],
    ['--inspect=9229', 'inspect'],
    ['--inspect-brk=0', 'inspect-brk'],
    ['--remote-debugging-port=9222', 'remote-debugging-port'],
    ['-remote-debugging-port=9222', 'remote-debugging-port'],
    ['--REMOTE-DEBUGGING-PIPE', 'remote-debugging-pipe'],
    ['--js-flags=--expose-gc', 'js-flags'],
    ['--no-sandbox', 'no-sandbox'],
    ['--disable-web-security', 'disable-web-security'],
    ['--load-extension=/tmp/evil', 'load-extension'],
    ['--use-fake-device-for-media-stream', 'use-fake-device-for-media-stream'],
    ['--use-file-for-fake-audio-capture=/tmp/words.wav', 'use-file-for-fake-audio-capture'],
    ['--use-fake-ui-for-media-stream', 'use-fake-ui-for-media-stream'],
  ])('refuses %s', (argument, name) => {
    expect(forbiddenSwitch([app, '--lang=en', argument], { selfTest: false })).toBe(name);
    expect(forbiddenSwitch([app, argument], { selfTest: true })).toBe(name);
  });

  it('allows the stand-in keychain only for a self-test', () => {
    expect(forbiddenSwitch([app, '--use-mock-keychain'], { selfTest: false })).toBe('use-mock-keychain');
    expect(forbiddenSwitch([app, '--self-test', '--use-mock-keychain'], { selfTest: true })).toBeNull();
  });

  it('reads switches and their values', () => {
    const argv = [app, '--self-test=live', '--user-data-dir=/tmp/a=b', '--bare'];
    expect(hasSwitch(argv, 'self-test')).toBe(true);
    expect(hasSwitch(argv, 'self')).toBe(false);
    expect(switchValue(argv, 'self-test')).toBe('live');
    expect(switchValue(argv, 'user-data-dir')).toBe('/tmp/a=b');
    expect(switchValue(argv, 'bare')).toBeNull();
    expect(switchValue(argv, 'missing')).toBeNull();
    // The program's own path is never read as a switch.
    expect(hasSwitch(['--self-test'], 'self-test')).toBe(false);
  });
});
