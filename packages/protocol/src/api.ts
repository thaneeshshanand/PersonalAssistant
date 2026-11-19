import { z } from 'zod';
import type { Contract } from './contract';

/**
 * The public API of the core: everything a client (the desktop app today, a
 * remote client later) is allowed to ask for. Clients can call nothing else.
 */

const NoParams = z.object({}).strict();

export const SystemStatus = z.object({
  appVersion: z.string(),
  coreVersion: z.string(),
  startedAt: z.string(),
  database: z.object({
    encrypted: z.boolean(),
    cipher: z.string(),
    schemaVersion: z.number().int().nonnegative(),
  }),
  runtime: z.object({
    node: z.string(),
    platform: z.string(),
  }),
});
export type SystemStatus = z.infer<typeof SystemStatus>;

export const api = {
  'system.status': { params: NoParams, result: SystemStatus },
} satisfies Contract;

export type Api = typeof api;

/** Events the core pushes to clients. */
export const events = {
  'core.ready': SystemStatus,
  'core.failed': z.object({ message: z.string() }),
} as const;

export type EventTopic = keyof typeof events;
