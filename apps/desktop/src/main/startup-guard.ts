/**
 * Command-line switches that would open a way around the app's protections:
 * attaching a debugger, loading other code into it, or weakening the window's
 * sandbox. An installed build refuses to start with any of them. (Development
 * and test runs need some of these, so the check applies to installed builds only.)
 */
export const FORBIDDEN_SWITCHES: readonly string[] = [
  'inspect',
  'inspect-brk',
  'inspect-brk-node',
  'inspect-port',
  'inspect-publish-uid',
  'remote-debugging-port',
  'remote-debugging-pipe',
  'remote-debugging-address',
  'remote-allow-origins',
  'js-flags',
  'no-sandbox',
  'disable-web-security',
  'allow-running-insecure-content',
  'disable-site-isolation-trials',
  'load-extension',
  'disable-extensions-except',
  // Stand-ins for the microphone, used by tests: an installed app only ever hears the real one.
  'use-fake-device-for-media-stream',
  'use-file-for-fake-audio-capture',
  'use-fake-ui-for-media-stream',
];

/** Allowed only together with --self-test, which never touches real data. */
export const SELF_TEST_ONLY_SWITCHES: readonly string[] = ['use-mock-keychain'];

/** The name of a switch argument, without dashes or value. Chromium accepts one dash or two. */
function switchName(argument: string): string | null {
  const match = /^--?([A-Za-z][A-Za-z0-9-]*)(=|$)/.exec(argument);
  return match ? match[1]!.toLowerCase() : null;
}

export function hasSwitch(argv: readonly string[], name: string): boolean {
  return argv.slice(1).some((argument) => switchName(argument) === name);
}

/** The value of `--name=value`, or null when the switch is absent or bare. */
export function switchValue(argv: readonly string[], name: string): string | null {
  for (const argument of argv.slice(1)) {
    if (switchName(argument) !== name) continue;
    const equals = argument.indexOf('=');
    return equals === -1 ? null : argument.slice(equals + 1);
  }
  return null;
}

/** The first switch that an installed build must not be started with, if any. */
export function forbiddenSwitch(argv: readonly string[], options: { selfTest: boolean }): string | null {
  for (const argument of argv.slice(1)) {
    const name = switchName(argument);
    if (name === null) continue;
    if (FORBIDDEN_SWITCHES.includes(name)) return name;
    if (!options.selfTest && SELF_TEST_ONLY_SWITCHES.includes(name)) return name;
  }
  return null;
}
