import { z } from 'zod';
import type { Contract } from './contract';

/**
 * Host ports: the small set of things the core asks its host to do because
 * they depend on the platform (Keychain on a Mac, a secret manager in the
 * cloud). The core calls these; clients never can.
 */

const NoParams = z.object({}).strict();

/** Secret names are a fixed, boring shape so a name can never be a path. */
export const SecretName = z.string().regex(/^[a-z][a-z0-9._-]{0,63}$/);

export const HostConfig = z.object({
  /** Directory the core owns for its database. Never grantable to the agent. */
  dataDir: z.string().min(1),
  appVersion: z.string().min(1),
  /** "fake" is a scripted engine for tests; hosts must never offer it in a released build. */
  engine: z.enum(['claude', 'fake']),
  /** Host locations that may never be shared with the agent, such as the app's own files. */
  protectedDirs: z.array(z.string().min(1)),
  /** Overrides the user's home folder. For tests; null in normal use. */
  home: z.string().min(1).nullable(),
  /** How often to look for due reminders and tasks, in milliseconds. Null for the default. */
  schedulerIntervalMs: z.number().int().min(100).nullable(),
  /** Where the Claude engine program is, when the host ships its own copy. Null to let the SDK find it. */
  claudeExecutable: z.string().min(1).nullable(),
  /** A stand-in for Google's servers. For tests; null in normal use. */
  googleBaseUrl: z.string().url().nullable(),
  /** A stand-in for the model providers reached with a key. For tests; null in normal use. */
  providerBaseUrl: z.string().url().nullable(),
});
export type HostConfig = z.infer<typeof HostConfig>;

export const hostPorts = {
  'host.config': { params: NoParams, result: HostConfig },
  'secrets.get': {
    params: z.object({ name: SecretName }).strict(),
    result: z.string().nullable(),
  },
  'secrets.set': {
    params: z.object({ name: SecretName, value: z.string().min(1).max(8192) }).strict(),
    result: z.null(),
  },
  'secrets.delete': {
    params: z.object({ name: SecretName }).strict(),
    result: z.null(),
  },
  /** Shows the platform's folder picker. Resolves to null when the user cancels. */
  'folders.pick': {
    params: z
      .object({ title: z.string().min(1).max(200), startIn: z.string().max(4096).nullable() })
      .strict(),
    result: z.string().nullable(),
  },
  /** Shows a notification to the user, wherever this host can reach them. */
  'notifications.show': {
    params: z
      .object({
        title: z.string().min(1).max(120),
        body: z.string().max(600),
        /** What the notification is about, so the host can offer the right buttons. */
        about: z.discriminatedUnion('kind', [
          z.object({ kind: z.literal('reminder'), id: z.string().min(1).max(64) }),
          z.object({ kind: z.literal('birthday') }),
          z.object({ kind: z.literal('task') }),
          z.object({ kind: z.literal('inbox') }),
        ]),
      })
      .strict(),
    result: z.null(),
  },
  /**
   * Opens a page in the user's own browser. Used for one thing: Google's
   * sign-in page. The host checks the address before opening anything.
   */
  'browser.open': {
    params: z.object({ url: z.string().url().max(4096) }).strict(),
    result: z.null(),
  },
  /** Moves a file to the platform's trash, where the user can restore it. */
  'files.trash': {
    params: z.object({ path: z.string().min(1).max(4096) }).strict(),
    result: z.null(),
  },
} satisfies Contract;

export type HostPorts = typeof hostPorts;
