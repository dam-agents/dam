import { z } from "zod";

import { agentPermissionSchema } from "../agents/permissions.js";

export const AGENT_SCOPES = [
  "agents:read",
  "agents:operate",
  "agents:manage",
] as const;

export const CREDENTIAL_SCOPES = [
  "credentials:read",
  "credentials:manage",
] as const;

export const SATELLITE_SCOPES = ["satellites:serve"] as const;

export const ALL_SCOPES = [
  ...AGENT_SCOPES,
  ...CREDENTIAL_SCOPES,
  ...SATELLITE_SCOPES,
] as const;

export const scopeSchema = z.enum(ALL_SCOPES);

const agentBindingSchema = z.union([
  z.literal("*"),
  z
    .array(z.string().min(1))
    .min(1)
    .max(256)
    .transform((arr) => Array.from(new Set(arr))),
]);

export const accessEntrySchema = z
  .object({
    area: z.enum(["agents", "credentials", "satellites"]),
    action: z.enum(["read", "operate", "manage", "serve"]),
    reach: z.union([
      z.literal("all"),
      z
        .array(z.string().min(1))
        .min(1)
        .max(256)
        .transform((arr) => Array.from(new Set(arr))),
    ]),
    permissions: z
      .array(agentPermissionSchema)
      .min(1)
      .transform((arr) => Array.from(new Set(arr)))
      .optional(),
  })
  .refine(
    (entry) => scopeSchema.safeParse(`${entry.area}:${entry.action}`).success,
    { message: "this area has no such action" },
  )
  .refine(
    (entry) =>
      entry.permissions === undefined ||
      (entry.area === "agents" && entry.action === "manage"),
    { message: "only managing agents is narrowed to agent permissions" },
  );

export const apiKeyCreateInputSchema = z.object({
  name: z.string().min(1).max(100),
  scopes: z
    .array(scopeSchema)
    .min(1)
    .transform((arr) => Array.from(new Set(arr))),
  agentIds: agentBindingSchema.default("*"),
  expiresAt: z.string().datetime().nullable().optional(),
});

export const apiKeyRevokeInputSchema = z.object({
  id: z.string().min(1),
});
