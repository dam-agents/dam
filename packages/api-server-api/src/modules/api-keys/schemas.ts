import { z } from "zod";
import { isPermission, type Permission } from "../access/index.js";

/* UNIT_BOUNDARY_DESCRIPTION: a list of permission names a key is made with: each a name of the one permission table, each once. Which of them a key may hold is the service's to decide, against the key's principal. */
const permissionListSchema = z
  .array(
    z.custom<Permission>(
      (name) => typeof name === "string" && isPermission(name),
      { message: "not a permission" },
    ),
  )
  .transform((names) => [...new Set(names)].sort());

export const apiKeyCreateInputSchema = z.object({
  name: z.string().min(1).max(100),
  scopes: permissionListSchema.refine((names) => names.length > 0, {
    message: "a key holds at least one permission",
  }),
  agentId: z.string().min(1).optional(),
  subAgentScopes: permissionListSchema.optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

export const apiKeyRevokeInputSchema = z.object({
  id: z.string().min(1),
});
