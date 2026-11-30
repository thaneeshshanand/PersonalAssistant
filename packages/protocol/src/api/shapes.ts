import { z } from 'zod';

// Small shapes the request lists share. Not part of what the package offers.
export const NoParams = z.object({}).strict();
export const Id = z.string().min(1).max(64);
