/**
 * The switches that exist for running from source and for the tests: a data
 * folder of its own, the scripted engine, stand-ins for Google and the model
 * providers, and files the tests read and write in place of a dialog, the
 * microphone or a voice.
 *
 * An installed app ignores every one of them. That holds because this is the
 * only place one is read, and nothing is read when the app is packaged.
 */
export const DEV_SWITCHES = [
  'ASSISTANT_USER_DATA',
  'ASSISTANT_ENGINE',
  'ASSISTANT_E2E_HOME',
  'ASSISTANT_E2E_TICK_MS',
  'ASSISTANT_E2E_GOOGLE_URL',
  'ASSISTANT_E2E_PROVIDER_URL',
  'ASSISTANT_E2E_CONFIRM_FILE',
  'ASSISTANT_E2E_VOICE_MODEL_DIR',
  'ASSISTANT_E2E_BROWSER_FILE',
  'ASSISTANT_E2E_PICK_FILE',
  'ASSISTANT_E2E_NOTICES_FILE',
  'ASSISTANT_E2E_LISTEN_FILE',
  'ASSISTANT_E2E_CARD_FILE',
  'ASSISTANT_E2E_SPEAK_FILE',
] as const;

export type DevSwitch = (typeof DEV_SWITCHES)[number];

/** What a switch is set to, or undefined when it is not set or the app is an installed one. */
export function devSwitch(
  app: { readonly isPackaged: boolean },
  name: DevSwitch,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  return app.isPackaged ? undefined : env[name];
}
