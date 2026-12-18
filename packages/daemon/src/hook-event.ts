import { z } from 'zod';
import type { HookEventParams } from '@sessionhub/protocol';

/** The shape of HookEventParams, for events from a socket or from the spool. */
export const hookEventSchema: z.ZodType<HookEventParams> = z.object({
  id: z.string().max(100).optional(),
  agent: z.string(),
  event: z.string(),
  payload: z.record(z.string(), z.unknown()),
  sessionEnv: z.string().nullable(),
  configDir: z.string().nullable(),
  ancestors: z.array(z.number().int()),
  ancestorNames: z.array(z.string().max(256)).optional(),
  inbox: z.object({ address: z.string().min(1), token: z.string().nullable() }).optional(),
  searchPath: z.string().optional(),
  at: z.number(),
});
