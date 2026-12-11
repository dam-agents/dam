import { startupItemDeclarationSchema } from "agent-runtime-api";
import { z } from "zod";
import { grantScope } from "../connections/types.js";
import { agentNameSchema, avatarSchema } from "../agents/schemas.js";
import { AVATAR_CHARACTERS } from "../agents/avatar/svg.js";
import { agentSetupResourcesSchema, agentSetupShape } from "../agents/setup.js";
import {
  isProviderPresetType,
  type ProviderPresetType,
} from "../connections/providers.js";
import {
  egressPresetSchema,
  egressRuleFieldsSchema,
  refuseNarrowedWildcardHost,
  ruleVerdictSchema,
} from "../egress-rules/schemas.js";
import { precheckSchema, quietWindowSchema } from "../schedules/schemas.js";
import { harnessFamilySchema } from "../templates/schemas.js";

export const starterKitIdSchema = z
  .string()
  .min(1)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, digits and dashes");

export const starterKitCatalogNameSchema = starterKitIdSchema;

export const starterKitCategorySchema = z.enum([
  "knowledge",
  "software",
  "productivity",
  "research",
  "other",
]);

export const starterKitConnectionRequirementSchema = z.object({
  accepts: z.array(z.string().min(1)).min(1),
  required: z.boolean().default(false),
  note: z.string().optional(),
});

export const starterKitChannelSchema = z.object({
  type: z.enum(["slack", "telegram"]),
  conversation: z.enum(["channel", "direct"]).default("channel"),
  note: z.string().optional(),
});

const scheduleCommon = {
  name: z.string().min(1),
  task: z.string().min(1),
  description: z.string().min(1).optional(),
  enabled: z.boolean().default(true),
  sessionMode: z.enum(["continuous", "fresh"]).optional(),
  precheck: precheckSchema.optional(),
};

export const starterKitCronScheduleSchema = z.object({
  ...scheduleCommon,
  cron: z.string().min(1),
});

export const starterKitRRuleScheduleSchema = z.object({
  ...scheduleCommon,
  rrule: z.string().min(1),
  timezone: z.string().min(1),
});

export const starterKitScheduleSchema = z.union([
  starterKitCronScheduleSchema,
  starterKitRRuleScheduleSchema,
]);

export const starterKitBundledSkillsSchema = z.object({
  path: z.string().min(1),
});

export const resolvedSkillSchema = z.object({
  name: z.string().min(1),
  description: z.string(),
});

const providerListSchema = z.array(
  z.custom<ProviderPresetType>(
    (v) => typeof v === "string" && isProviderPresetType(v),
    "unknown provider type",
  ),
);

export const starterKitImageSchema = z.object({
  ref: z.string().min(1),
  harness: harnessFamilySchema.optional(),
  providers: providerListSchema.optional(),
});

export const starterKitEgressRuleSchema = egressRuleFieldsSchema
  .extend({ verdict: ruleVerdictSchema.default("allow") })
  .superRefine(refuseNarrowedWildcardHost);

export const starterKitKnowledgeBaseSchema = z.object({
  shareRoots: z.array(z.string().min(1)).min(1).max(20),
});

export const starterKitResourcesSchema = agentSetupResourcesSchema.extend({
  note: z.string().min(1).optional(),
});

/**
 * UNIT_BOUNDARY_DESCRIPTION: the avatar an Agent created from the kit starts
 * with: a built-in character, never a custom one. A kit.yaml that still
 * declares a custom avatar (`emoji:…` or a `{path}` image) keeps loading,
 * with no avatar, so removing the feature never takes a kit out of an
 * install's catalog.
 */
export const starterKitAvatarSchema = z
  .enum(AVATAR_CHARACTERS)
  .optional()
  .catch(undefined);

export const starterKitStartupItemsSchema = z
  .array(startupItemDeclarationSchema)
  .max(20)
  .default([])
  .refine(
    (items) => new Set(items.map((item) => item.name)).size === items.length,
    "each startup item has a name of its own",
  );

const harnessCommandNameSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9:_-]*$/, "a command name without the leading slash");

export const starterKitSchema = z.object({
  schemaVersion: z.literal("v1"),
  id: starterKitIdSchema,
  name: z.string().min(1),
  description: z.string().min(1),
  tagline: z.string().min(1).optional(),
  category: starterKitCategorySchema,
  icon: z.string().min(1).optional(),
  avatar: starterKitAvatarSchema,
  video: z.url().optional(),
  docsUrl: z.url().optional(),
  image: starterKitImageSchema.optional(),
  egressPreset: egressPresetSchema.optional(),
  egressRules: z.array(starterKitEgressRuleSchema).max(50).default([]),
  resources: starterKitResourcesSchema.optional(),
  knowledgeBase: starterKitKnowledgeBaseSchema.optional(),
  install: agentSetupShape.install,
  harnesses: z.array(harnessFamilySchema).min(1).optional(),
  providers: providerListSchema.min(1).optional(),
  defaultModel: z
    .string()
    .min(1)
    .max(128)
    .regex(
      /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]*$/,
      "a model id: letters, digits and `.` `_` `-` `/` `:` `[` `]`",
    )
    .optional(),
  seed: z
    .object({
      url: z.url().optional(),
      self: z.literal(true).optional(),
      ref: z.string().min(1).optional(),
      commit: z
        .string()
        .regex(/^[0-9a-f]{40}$/i)
        .optional(),
      into: z.enum(["work", "home"]).default("work"),
    })
    .meta({
      oneOf: [{ required: ["url"] }, { required: ["self"] }],
    })
    .refine((seed) => (seed.url ? 1 : 0) + (seed.self ? 1 : 0) === 1, {
      message:
        "a seed names exactly one of `url` (another repository) or `self: true` (the repository this kit is read from)",
    })
    .optional(),
  onboarding: z
    .union([
      z.literal(false),
      z.object({ prompt: z.string().min(1) }),
      z.object({ command: harnessCommandNameSchema }),
    ])
    .optional(),
  connections: z.array(starterKitConnectionRequirementSchema).default([]),
  channels: z.array(starterKitChannelSchema).default([]),
  schedules: z.array(starterKitScheduleSchema).default([]),
  skills: agentSetupShape.skills,
  bundledSkills: starterKitBundledSkillsSchema.optional(),
  env: agentSetupShape.env,
  requireConnectionAddress: z.boolean().optional(),
  startupItems: starterKitStartupItemsSchema,
});

export const onboardingStepSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(120),
  done: z.boolean(),
});

export const starterKitEntryPublisherSchema = z.object({
  name: z.string().trim().min(1).max(80),
  url: z
    .url({ protocol: /^https$/ })
    .meta({ pattern: "^https://" })
    .optional(),
});

export const starterKitCatalogEntrySchema = z.object({
  id: starterKitIdSchema.optional(),
  path: z.string().min(1).default("."),
  url: z.url().optional(),
  ref: z.string().min(1).optional(),
  publisher: starterKitEntryPublisherSchema.optional(),
});

export const starterKitCatalogSchema = z.object({
  kits: z.array(starterKitCatalogEntrySchema),
});

export const starterKitGetInputSchema = z.object({
  catalog: starterKitCatalogNameSchema,
  id: starterKitIdSchema,
});

export const starterKitScheduleTimingSchema = z.union([
  z.object({ cron: z.string().min(1) }),
  z.object({ rrule: z.string().min(1), timezone: z.string().min(1) }),
]);

export const starterKitScheduleOverrideSchema = z.object({
  name: z.string().min(1),
  timing: starterKitScheduleTimingSchema.optional(),
  sessionMode: z.enum(["continuous", "fresh"]).optional(),
  enabled: z.boolean().optional(),
  quietHours: z.array(quietWindowSchema).optional(),
  precheck: precheckSchema.nullable().optional(),
});

export const LINKED_KIT_CATALOG = "link";

export const starterKitInspectInputSchema = z.object({
  url: z.url({ protocol: /^https$/ }),
});

export const starterKitLinkSchema = z.object({
  url: z.url({ protocol: /^https$/ }),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
});

const kitApplyFields = {
  catalog: starterKitCatalogNameSchema,
  kitId: starterKitIdSchema,
  link: starterKitLinkSchema.optional(),
  // UNIT_BOUNDARY_DESCRIPTION: the `reviewedDigest` of the view the person looked at, so an apply that would set up a different resolution is refused; a client that sends none is applied as the resolution the server reads now.
  reviewedDigest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  connectionIds: z.array(z.string().min(1)).default([]),
  // UNIT_BOUNDARY_DESCRIPTION: the scope the Agent holds each of these Connections with, by Connection id: what the owner chose for a GitHub sign-in or installation while setting the kit up. A Connection it does not name is granted as it is.
  connectionScopes: z.record(z.string(), grantScope).optional(),
  slackChannelIds: z.array(z.string().min(1)).optional(),
  skipSchedules: z.array(z.string().min(1)).default([]),
  scheduleOverrides: z.array(starterKitScheduleOverrideSchema).default([]),
};

const namesItsLink = (input: { catalog: string; link?: unknown }) =>
  (input.catalog === LINKED_KIT_CATALOG) === !!input.link;
const NAMES_ITS_LINK = {
  message: `a kit from a link names catalog "${LINKED_KIT_CATALOG}" and its link; a catalog kit names neither`,
};

export const starterKitApplyInputSchema = z
  .object({
    ...kitApplyFields,
    name: agentNameSchema,
    avatar: avatarSchema.optional(),
    templateId: z.string().min(1).optional(),
    restricted: z.boolean().optional(),
  })
  .refine(namesItsLink, NAMES_ITS_LINK);

export const starterKitApplyToAgentInputSchema = z
  .object({ ...kitApplyFields, agentId: z.string().min(1) })
  .refine(namesItsLink, NAMES_ITS_LINK);

export const seedStampSchema = z.object({
  url: z.string().min(1),
  branch: z.string().min(1).optional(),
  commit: z.string().regex(/^[0-9a-f]{40}$/i),
});

export const kitUpdatePendingSchema = z.object({
  targetCommit: z.string().regex(/^[0-9a-f]{40}$/i),
  startedAt: z.string().min(1),
  nudgedAt: z.string().min(1).optional(),
});

export const kitUpdateAgentInputSchema = z.object({
  agentId: z.string().min(1),
});

export const onboardingChecklistInputSchema = kitUpdateAgentInputSchema.extend({
  steps: z
    .array(onboardingStepSchema.omit({ done: true }))
    .min(1)
    .max(20),
});

export const onboardingStepInputSchema = kitUpdateAgentInputSchema.extend({
  id: onboardingStepSchema.shape.id,
});

export const kitUpdateReportInputSchema = kitUpdateAgentInputSchema.extend({
  commit: kitUpdatePendingSchema.shape.targetCommit,
});
