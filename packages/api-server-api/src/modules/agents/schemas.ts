import { sessionSettingsSchema } from "agent-runtime-api";
import { harnessFamilySchema } from "../templates/schemas.js";
import { z } from "zod";
import { grantScope } from "../connections/types.js";
import { AVATAR_CHARACTERS } from "./avatar/svg.js";
import { egressPresetSchema } from "../egress-rules/schemas.js";
import { envVarSchema } from "../shared.js";
import {
  VIEWER_ALLOWLIST_MAX,
  viewerEmailSchema,
} from "../artifact-library/schemas.js";

const idSchema = z.object({ id: z.string().min(1) });

function toMemoryMi(v: string): number {
  return v.endsWith("Gi")
    ? Number(v.slice(0, -2)) * 1024
    : Number(v.slice(0, -2));
}

export const storageQuantitySchema = z
  .string()
  .regex(/^\d+(Mi|Gi)$/, "storage must look like '512Mi' or '10Gi'")
  .refine((v) => toMemoryMi(v) >= 1024, {
    message: "storage must be at least 1Gi",
  });

export const agentListInputSchema = z
  .object({ scope: z.enum(["mine", "all"]) })
  .optional();
export const agentGetInputSchema = idSchema;
export const agentSetEditorsInputSchema = z.object({
  id: z.string().min(1),
  editors: z
    .array(viewerEmailSchema)
    .max(VIEWER_ALLOWLIST_MAX)
    .transform((emails) => [...new Set(emails)]),
});
export const agentLeaveInputSchema = idSchema;
export const agentRemovedEditorsInputSchema = idSchema;
export const agentBackgroundWorkInputSchema = idSchema;
export const agentDeleteInputSchema = idSchema;
export const agentRestartInputSchema = idSchema;
export const agentWakeInputSchema = idSchema;
export const browserStreamTicketInputSchema = idSchema.extend({
  viewerOrigin: z
    .url()
    .max(2048)
    .refine((value) => {
      const url = new URL(value);
      return ["http:", "https:"].includes(url.protocol) && url.origin === value;
    }, "The viewer must name a web origin, not a path."),
});
export const agentRetryWorkspaceInputSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["workspace-seed", "workspace-command"]),
});
export const agentSleepInputSchema = idSchema;
export const agentLinkTicketInputSchema = idSchema;
export const agentSetDisabledInputSchema = idSchema.extend({
  disabled: z.boolean(),
});
export const agentUpgradeInputSchema = idSchema.extend({
  expectedToImage: z.string().min(1).optional(),
});
export const agentDisconnectSlackInputSchema = idSchema.extend({
  slackChannelId: z.string().min(1).optional(),
});

export const avatarSchema = z.enum(AVATAR_CHARACTERS);

export const agentKindSchema = z.enum(["knowledge-base"]);

export const AGENT_ID_RE = /^agent-[0-9a-f]{16}$/;

export const agentNameSchema = z
  .string()
  .min(1)
  .refine((n) => !AGENT_ID_RE.test(n), {
    message: "agent name cannot have the shape of an agent ID",
  });

export const agentCreateInputSchema = z.object({
  name: agentNameSchema,
  templateId: z.string().optional(),
  image: z.string().optional(),
  harness: harnessFamilySchema.optional(),
  // UNIT_BOUNDARY_DESCRIPTION: the chat default the new Agent starts on, as `<provider>/<model id>` and the per-session settings that default keeps, checked against the providers it is granted rather than against a runtime that has not said hello yet.
  model: z.string().min(1).optional(),
  settings: sessionSettingsSchema.optional(),
  description: z.string().optional(),
  avatar: avatarSchema.optional(),
  env: z.array(envVarSchema).max(64).optional(),
  secretRef: z.string().optional(),
  registryCredential: z
    .object({
      server: z.string().min(1),
      username: z.string().min(1),
      password: z.string().min(1),
    })
    .optional(),
  egressPreset: egressPresetSchema.optional(),
  requireConnectionAddress: z.boolean().optional(),
  gitRepo: z
    .object({
      url: z.url(),
      ref: z.string().min(1).optional(),
      commit: z.string().min(1).optional(),
      branch: z.string().min(1).optional(),
      into: z.enum(["work", "home"]).optional(),
    })
    .optional(),
  connectionIds: z.array(z.string()).optional(),
  // UNIT_BOUNDARY_DESCRIPTION: the scope the new Agent holds each of these Connections with, by Connection id, for the ones in `connectionIds`. The Agent is granted them with it once it exists, so it never holds one without it. A scope its launcher holds the Connection with wins over one named here.
  connectionScopes: z.record(z.string(), grantScope).optional(),
  providerConnectionId: z.string().min(1).optional(),
  // UNIT_BOUNDARY_DESCRIPTION: kept only so a create that still asks for a container Agent is refused with a reason. Every Agent is a machine; the field is not written to the spec.
  vm: z.boolean().optional(),
  storage: storageQuantitySchema.optional(),
  // UNIT_BOUNDARY_DESCRIPTION: the new Agent is a Restricted Agent. Only its creation can say so: no later call sets or clears it.
  restricted: z.boolean().optional(),
});
/**
 * UNIT_BOUNDARY_DESCRIPTION: What making a sub-agent takes, for every caller:
 * the parent, a name, a description, an avatar, a harness and a model, and
 * nothing else. An Agent may make one with its own key, so this is its own
 * closed list, never the owner's create input: an unknown field is refused,
 * and a field added to the owner's create never reaches here. Everything
 * else an Agent can hold is given afterwards, through the call and the
 * permission that part already has.
 */
export const subAgentCreateInputSchema = z.strictObject({
  parentId: z.string().min(1),
  name: agentNameSchema,
  description: z.string().optional(),
  avatar: avatarSchema.optional(),
  harness: harnessFamilySchema.optional(),
  model: z.string().min(1).optional(),
});

export const agentPatchSchema = z.object({
  id: z.string().min(1),
  name: agentNameSchema.max(255).optional(),
  description: z.string().optional(),
  avatar: avatarSchema.nullable().optional(),
  env: z.array(envVarSchema).max(64).optional(),
  secretRef: z.string().optional(),
  hibernationTimeoutMin: z.number().int().min(0).nullable().optional(),
  requireConnectionAddress: z.boolean().optional(),
  whisper: z.boolean().optional(),
  webSearchControl: z.boolean().optional(),
});

export const agentUpdateInputSchema = agentPatchSchema.pick({
  id: true,
  name: true,
  description: true,
  avatar: true,
});

export const agentSetEnvInputSchema = z.object({
  id: z.string().min(1),
  env: z.array(envVarSchema).max(64),
});

export const agentSetCredentialInjectionInputSchema = z.object({
  id: z.string().min(1),
  requireConnectionAddress: z.boolean(),
});

export const agentSetWhisperInputSchema = z.object({
  id: z.string().min(1),
  whisper: z.boolean(),
});

export const agentSetWebSearchControlInputSchema = z.object({
  id: z.string().min(1),
  webSearchControl: z.boolean(),
});

export const agentConnectSlackInputSchema = z.object({
  id: z.string().min(1),
  slackChannelId: z.string().min(1),
  ambient: z.boolean().optional(),
  history: z.boolean().optional(),
  postOnly: z.boolean().optional(),
  customEmoji: z
    .array(
      z
        .string()
        .regex(
          /^[a-z0-9_'+-]{1,100}$/,
          "Use lowercase letters, digits, - _ + or ' (no colons).",
        ),
    )
    .length(8)
    .nullable()
    .optional(),
});

export const agentListTelegramChatsInputSchema = z.object({
  agentId: z.string().min(1),
});

export const agentUnbindTelegramChatInputSchema = z.object({
  agentId: z.string().min(1),
  conversationId: z.string().min(1),
});

export const agentBindTelegramChatInputSchema = z.object({
  agentId: z.string().min(1),
  flowId: z.string().min(1),
});

export const agentPeekBindFlowInputSchema = z.object({
  flowId: z.string().min(1),
});

export const agentBindSlackChannelInputSchema = z.object({
  agentId: z.string().min(1),
  flowId: z.string().min(1),
  postOnly: z.boolean().optional(),
});
