import { z } from "zod";
import {
  VIEWER_ALLOWLIST_MAX,
  viewerEmailSchema,
} from "../artifact-library/schemas.js";

export const ENVIRONMENT_EXPIRY_MAX_DAYS = 30;
export const ENVIRONMENT_EXPIRY_DEFAULT_DAYS = 7;

export const environmentNameSchema = z
  .string()
  .regex(
    /^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$/,
    "lowercase letters, digits and hyphens, at most 24, starting and ending with a letter or digit",
  );

export const environmentEndpointNameSchema = z
  .string()
  .regex(
    /^[a-z][a-z0-9]{0,11}$/,
    "lowercase letters and digits, at most 12, starting with a letter",
  );

// UNIT_BOUNDARY_DESCRIPTION: the path on an endpoint that answers 2xx or 3xx once its app is ready, such as `/healthz`; the gate shows its loading page until it does.
export const environmentReadyPathSchema = z
  .string()
  .max(256)
  .regex(
    /^\/[\x21-\x7e]*$/,
    "a path starting with /, of printable characters and no spaces",
  );

export const environmentEndpointSchema = z.object({
  name: environmentEndpointNameSchema,
  port: z.number().int().min(1).max(65535),
  ready: environmentReadyPathSchema.optional(),
});

/* UNIT_BOUNDARY_DESCRIPTION: the ports an App's machine serves its own parts on: the runtime, the browser display and the model router. An endpoint on one of them would never answer, because the runtime refuses to forward to it and the App's own server cannot listen there. Only a new App is checked, so one made on such a port before still lists. */
export const RESERVED_ENVIRONMENT_PORTS: readonly number[] = [
  8080, 5999, 24180,
];

export function reservedPortMessage(port: number): string {
  return `port ${port} is taken by the App's own machine, so pick another; ${RESERVED_ENVIRONMENT_PORTS.join(", ")} are reserved`;
}

export const environmentEndpointsSchema = z
  .array(environmentEndpointSchema)
  .min(1)
  .max(8)
  .refine(
    (endpoints) =>
      new Set(endpoints.map((e) => e.name)).size === endpoints.length,
    "endpoint names must be unique",
  )
  .superRefine((endpoints, ctx) => {
    for (const [index, { port }] of endpoints.entries())
      if (RESERVED_ENVIRONMENT_PORTS.includes(port))
        ctx.addIssue({
          code: "custom",
          path: [index, "port"],
          message: reservedPortMessage(port),
        });
  });

// UNIT_BOUNDARY_DESCRIPTION: a list of people by email, at most as many as an artifact's viewers, whose editor the app reuses for it.
export const environmentMembersSchema = z
  .array(viewerEmailSchema)
  .max(VIEWER_ALLOWLIST_MAX);

// UNIT_BOUNDARY_DESCRIPTION: an Agent named on a list by its id, of any owner; the same cap as the people on it.
export const environmentMemberAgentIdsSchema = z
  .array(z.string().trim().min(1).max(253))
  .max(VIEWER_ALLOWLIST_MAX);

// UNIT_BOUNDARY_DESCRIPTION: an Agent on a list, as its owner sees it: who it is and whose, and when it last opened one of the Environments the list covers; an Agent since deleted is not listed.
export const environmentMemberAgentSchema = z.object({
  agentId: z.string(),
  name: z.string(),
  ownerName: z.string().nullable(),
  lastOpenedAt: z.string().nullable(),
});

export const environmentEndpointViewSchema = environmentEndpointSchema.extend({
  url: z.string().nullable(),
});

export const environmentViewSchema = z.object({
  id: z.string(),
  owningAgentId: z.string(),
  name: z.string(),
  endpoints: z.array(environmentEndpointViewSchema),
  members: z.array(z.string()),
  memberAgents: z.array(environmentMemberAgentSchema),
  agentMemberCount: z.number().int(),
  // UNIT_BOUNDARY_DESCRIPTION: when it is deleted; null when it is kept with no expiry, as an artifact's is.
  expiresAt: z.string().nullable(),
  // UNIT_BOUNDARY_DESCRIPTION: how long it may sit idle before it sleeps, or "never"; null when its Agent is gone.
  idleTimeoutMin: z.union([z.number().int(), z.literal("never")]).nullable(),
  createdAt: z.string(),
  state: z.string(),
  // UNIT_BOUNDARY_DESCRIPTION: whether people see it in its Agent's browser panel alone, as a Restricted Agent's App: its addresses then answer no person's own browser or tool.
  panelOnly: z.boolean(),
  viewOnly: z.boolean().optional(),
});

// UNIT_BOUNDARY_DESCRIPTION: an Environment as its owning agent reads it: how many people may open it besides its owner, never who, and its expiry as a date or "never".
export const agentEnvironmentViewSchema = environmentViewSchema
  .omit({ members: true, memberAgents: true, agentMemberCount: true })
  .extend({
    peopleWhoMayOpen: z.number().int(),
    expiresAt: z.union([z.iso.datetime(), z.literal("never")]),
  });

// UNIT_BOUNDARY_DESCRIPTION: an Environment another Agent's list shares with the calling Agent, as that Agent reads it: what it is, whose, and its addresses, never who else may open it.
export const sharedEnvironmentViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  sharedWithYou: z.literal(true),
  owningAgentName: z.string(),
  ownerName: z.string().nullable(),
  endpoints: z.array(environmentEndpointViewSchema),
  expiresAt: z.union([z.iso.datetime(), z.literal("never")]),
  state: z.string(),
});

// UNIT_BOUNDARY_DESCRIPTION: an Agent's Environment Members on its page: its people by email, and its Agents.
export const agentEnvironmentMembersViewSchema = z.object({
  emails: z.array(z.string()),
  agents: z.array(environmentMemberAgentSchema),
});

export const environmentAgentLookupInputSchema = z.object({
  agentId: z.string().trim().min(1).max(253),
});

// UNIT_BOUNDARY_DESCRIPTION: what a person adding an Agent by id is shown before saving: its name and whose it is, or that the id names no Agent that can open an Environment.
export const environmentAgentLookupSchema = z.discriminatedUnion("found", [
  z.object({
    found: z.literal(true),
    agentId: z.string(),
    name: z.string(),
    ownerName: z.string().nullable(),
  }),
  z.object({ found: z.literal(false) }),
]);

export const environmentIdInputSchema = z.object({ id: z.string().min(1) });

export const environmentListInputSchema = z.object({
  owningAgentId: z.string().min(1),
});

// UNIT_BOUNDARY_DESCRIPTION: a link a person arrived with: the Agent whose browser panel should open, and the address of an App page to show in it.
export const environmentPanelTargetInputSchema = z.object({
  owningAgentId: z.string().min(1),
  address: z.string().min(1).max(4096),
});

// UNIT_BOUNDARY_DESCRIPTION: the address the panel may open for such a link, as the platform wrote it again, or null when the link names no page of an App that the Agent shows in its panel alone.
export const environmentPanelTargetSchema = z.object({
  url: z.string().nullable(),
});

export const environmentAgentMembersInputSchema = z.object({
  owningAgentId: z.string().min(1),
  emails: environmentMembersSchema,
  agentIds: environmentMemberAgentIdsSchema.optional(),
});

export const environmentMembersInputSchema = z.object({
  id: z.string().min(1),
  emails: environmentMembersSchema,
  agentIds: environmentMemberAgentIdsSchema.optional(),
});

// UNIT_BOUNDARY_DESCRIPTION: the owner's choice whether an Environment is kept awake: true keeps it from ever sleeping; false lets it sleep again after the install's default idle timeout for Environments.
export const environmentSetAwakeInputSchema = z.object({
  id: z.string().min(1),
  awake: z.boolean(),
});

// UNIT_BOUNDARY_DESCRIPTION: when the platform deletes an App: an ISO date-time, capped at the install's maximum, or "never" to keep it until someone deletes it.
export const environmentExpirySchema = z.union([
  z.iso.datetime(),
  z.literal("never"),
]);

// UNIT_BOUNDARY_DESCRIPTION: how long an App may sit idle before it sleeps, in whole minutes, capped at the install's maximum; "never" keeps it awake.
export const environmentIdleTimeoutSchema = z.union([
  z.number().int().min(1),
  z.literal("never"),
]);

// UNIT_BOUNDARY_DESCRIPTION: a new App of the owning Agent: its name, the endpoints it serves on a port each, and what it starts with. It holds no Connection and no network rule: its parent passes those on afterwards, each only as the parent holds it.
export const environmentCreateInputSchema = z.object({
  owningAgentId: z.string().min(1),
  name: environmentNameSchema,
  endpoints: environmentEndpointsSchema,
  // UNIT_BOUNDARY_DESCRIPTION: a command run in ~/work at every boot, as the App's first Startup Item.
  start: z.string().min(1).max(4000).optional(),
  storage: z
    .string()
    .regex(/^\d+Gi$/, "a size in Gi, such as 20Gi")
    .optional(),
  expiresAt: environmentExpirySchema.optional(),
  idleTimeoutMin: environmentIdleTimeoutSchema.optional(),
});

// UNIT_BOUNDARY_DESCRIPTION: what changes on an App: its name, its expiry, its idle timeout, and readiness paths by endpoint name, where null removes one. At least one is given.
export const environmentUpdateInputSchema = z
  .object({
    id: z.string().min(1),
    name: environmentNameSchema.optional(),
    expiresAt: environmentExpirySchema.optional(),
    idleTimeoutMin: environmentIdleTimeoutSchema.optional(),
    ready: z
      .record(
        environmentEndpointNameSchema,
        environmentReadyPathSchema.nullable(),
      )
      .optional(),
  })
  .refine(
    (input) =>
      input.name !== undefined ||
      input.expiresAt !== undefined ||
      input.idleTimeoutMin !== undefined ||
      input.ready !== undefined,
    "nothing to change: give a name, an expiry, an idle timeout or readiness paths",
  );

// UNIT_BOUNDARY_DESCRIPTION: the Agent whose shared Apps are listed: the Apps of other Agents whose lists name it.
export const environmentSharedWithInputSchema = z.object({
  agentId: z.string().min(1),
});
