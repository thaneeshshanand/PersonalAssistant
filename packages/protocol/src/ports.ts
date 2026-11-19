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
} satisfies Contract;

export type HostPorts = typeof hostPorts;
