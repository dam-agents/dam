import { z } from "zod";

export const SESSION_PINS_MAX = 200;

const idSchema = z.string().trim().min(1).max(256);

export const sessionPinKeySchema = z.object({
  agentId: idSchema,
  sessionId: idSchema,
});

export const sessionPinOrderInputSchema = z.object({
  agentId: idSchema,
  sessionIds: z
    .array(idSchema)
    .max(SESSION_PINS_MAX)
    .refine(
      (sessionIds) => new Set(sessionIds).size === sessionIds.length,
      "session ids must be unique",
    ),
});
