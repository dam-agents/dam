import { z } from "zod";
import { KEY_SCOPES, type Scope } from "../../scopes.js";

export const keyScopeSchema = z.enum(KEY_SCOPES as [Scope, ...Scope[]]);

const scopeListSchema = z
  .array(keyScopeSchema)
  .max(KEY_SCOPES.length)
  .transform((arr) => Array.from(new Set(arr)));

/* UNIT_BOUNDARY_DESCRIPTION: a new key is an owner key, with no `agentId`, or an Agent key for the one Agent `agentId` names, which also holds `subAgentScopes` on that Agent's sub-agents. An owner key needs at least one scope; an Agent key may hold none on itself and some on its sub-agents. */
export const apiKeyCreateInputSchema = z
  .object({
    name: z.string().min(1).max(100),
    scopes: scopeListSchema,
    agentId: z.string().min(1).optional(),
    subAgentScopes: scopeListSchema.optional(),
    expiresAt: z.string().datetime().nullable().optional(),
  })
  .refine((k) => k.agentId !== undefined || k.subAgentScopes === undefined, {
    message: "Only an Agent key holds scopes on sub-agents.",
    path: ["subAgentScopes"],
  })
  .refine(
    (k) =>
      k.scopes.length > 0 ||
      (k.agentId !== undefined && (k.subAgentScopes?.length ?? 0) > 0),
    { message: "A key needs at least one scope.", path: ["scopes"] },
  );

export const apiKeyRevokeInputSchema = z.object({
  id: z.string().min(1),
});
