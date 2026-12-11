import { z } from "zod";

export {
  getEnvResultSchema,
  getReceivedPromptsResultSchema,
  performFetchResultSchema,
  receivedPromptSchema,
  resetResultSchema,
  scriptEntrySchema,
  scriptFileSchema,
  setScriptInputSchema,
} from "api-server-api/e2e-schemas";

export const getEnvInputSchema = z.object({ name: z.string().min(1) }).strict();

export const performFetchInputSchema = z
  .object({
    url: z.string().url(),
    method: z.string().min(1).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.string().optional(),
    timeoutMs: z.number().int().positive().max(40_000).optional(),
  })
  .strict();
