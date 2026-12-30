import { z } from "zod";
import { artifactApiRequestInputSchema } from "agent-runtime-api";

import { ARTIFACT_ICON_RULE, isArtifactIcon } from "./icon.js";

import {
  sessionChoiceReferencesSchema,
  sessionPairSchema,
} from "../harness-config/schemas.js";
import {
  ARTIFACT_PROMPT_MAX_LENGTH,
  artifactPromptConversationSchema,
} from "./prompt.js";
import { pageDataPiecesSchema } from "./page-data.js";
import { artifactAgentAccessSchema, sharedAgentIdSchema } from "./shared.js";

export const artifactKindSchema = z.enum([
  "html",
  "jsx",
  "markdown",
  "code",
  "text",
  "binary",
]);

export const artifactVisibilitySchema = z.enum([
  "private",
  "restricted",
  "public",
]);

const artifactCreateVisibilitySchema = z.enum(["private", "public"]);

export const VIEWER_ALLOWLIST_MAX = 100;

export const viewerEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email().max(254));

export const ARTIFACT_TITLE_MAX_LENGTH = 300;

const titleSchema = z
  .string()
  .trim()
  .min(1, "title is required")
  .max(ARTIFACT_TITLE_MAX_LENGTH);

export const ARTIFACT_DESCRIPTION_MAX_LENGTH = 1000;

const descriptionSchema = z
  .string()
  .trim()
  .max(ARTIFACT_DESCRIPTION_MAX_LENGTH);

const fileNameSchema = z.string().trim().min(1).max(255);
const expiresInHoursSchema = z
  .number()
  .int()
  .positive()
  .max(24 * 365 * 10);

export const artifactIdInputSchema = z.object({ id: z.string().min(1) });

export const artifactListInputSchema = z.object({
  folderId: z.string().min(1).nullish(),
  agentId: z.string().min(1).optional(),
  search: z.string().trim().max(200).optional(),
});

export const artifactContentInputSchema = z.object({
  id: z.string().min(1),
  version: z.number().int().positive().optional(),
});

export const INLINE_CONTENT_MAX_BYTES = 2 * 1024 * 1024;

const contentOrUploadRef = {
  content: z.string().max(INLINE_CONTENT_MAX_BYTES).optional(),
  uploadRef: z.string().min(1).max(1024).optional(),
};

const sourcePathSchema = z.string().trim().min(1).max(1024);

export const artifactIconSchema = z
  .string()
  .trim()
  .refine(isArtifactIcon, ARTIFACT_ICON_RULE);

/* UNIT_BOUNDARY_DESCRIPTION: the Session that publishes a version, which the version records when the artifact's own Agent reported holding that Session. It only says where the version came from: nothing decides access by it. */
const publishingSessionSchema = z.string().trim().min(1).max(200);

export const artifactCreateInputSchema = z
  .object({
    title: titleSchema,
    description: descriptionSchema.optional(),
    icon: artifactIconSchema.optional(),
    ...contentOrUploadRef,
    fileName: fileNameSchema.optional(),
    kind: artifactKindSchema.optional(),
    contentType: z.string().trim().min(1).max(200).optional(),
    folderId: z.string().min(1).optional(),
    visibility: artifactCreateVisibilitySchema.optional(),
    interactive: z.boolean().optional(),
    expiresInHours: expiresInHoursSchema.nullish(),
    sourcePath: sourcePathSchema.optional(),
    agentId: z.string().min(1).optional(),
    data: pageDataPiecesSchema.optional(),
    sessionId: publishingSessionSchema.optional(),
  })
  .refine((v) => (v.content == null) !== (v.uploadRef == null), {
    message: "provide exactly one of content or uploadRef",
    path: ["content"],
  });

export const artifactUpdateInputSchema = z
  .object({
    id: z.string().min(1),
    title: titleSchema.optional(),
    description: descriptionSchema.nullish(),
    icon: artifactIconSchema.nullish(),
    folderId: z.string().min(1).nullish(),
    ...contentOrUploadRef,
    fileName: fileNameSchema.optional(),
    contentType: z.string().trim().min(1).max(200).optional(),
    sourcePath: sourcePathSchema.optional(),
    expectedVersion: z.number().int().positive().optional(),
    data: pageDataPiecesSchema.optional(),
    sessionId: publishingSessionSchema.optional(),
  })
  .refine((v) => !(v.content != null && v.uploadRef != null), {
    message: "provide at most one of content or uploadRef",
    path: ["content"],
  });

const agentAccessListSchema = z
  .array(artifactAgentAccessSchema)
  .max(VIEWER_ALLOWLIST_MAX)
  .refine((list) => new Set(list.map((a) => a.agentId)).size === list.length, {
    message: "name each agent once",
  });

const viewerEmailListSchema = z
  .array(viewerEmailSchema)
  .max(VIEWER_ALLOWLIST_MAX)
  .transform((emails) => [...new Set(emails)]);

export const artifactSharingInputSchema = z.object({
  id: z.string().min(1),
  visibility: artifactVisibilitySchema.optional(),
  expiresInHours: expiresInHoursSchema.nullish(),
  viewers: viewerEmailListSchema
    .optional()
    .describe(
      "The whole Viewer Allowlist. Replaces the stored list; omit to leave it as is.",
    ),
  addViewers: viewerEmailListSchema
    .optional()
    .describe(
      "Emails to add to the Viewer Allowlist, keeping the others. Not with viewers.",
    ),
  removeViewers: viewerEmailListSchema
    .optional()
    .describe(
      "Emails to take off the Viewer Allowlist, keeping the others. Not with viewers.",
    ),
  agents: agentAccessListSchema
    .optional()
    .describe(
      "Every agent the artifact is shared with. Replaces the stored list; omit to leave it as is.",
    ),
  addAgents: agentAccessListSchema
    .optional()
    .describe(
      "Agents to share it with, or whose access to change, keeping the others. Not with agents.",
    ),
  removeAgents: z
    .array(sharedAgentIdSchema)
    .max(VIEWER_ALLOWLIST_MAX)
    .optional()
    .describe(
      "Ids of agents to stop sharing it with, keeping the others. Not with agents.",
    ),
});

export const folderCreateInputSchema = z.object({
  name: z.string().trim().min(1, "name is required").max(200),
});

export const folderUpdateInputSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(200).optional(),
});

export const folderIdInputSchema = z.object({ id: z.string().min(1) });

export const artifactUploadInputSchema = z.object({ fileName: fileNameSchema });

const artifactApiFailureReasonSchema = z.enum([
  "invalid-request",
  "not-allowed",
  "agent-unreachable",
  "unsupported-runtime",
  "app-not-listening",
  "timeout",
  "response-too-large",
  "too-many-requests",
]);

export const artifactCallAgentApiInputSchema =
  artifactApiRequestInputSchema.safeExtend({
    artifactId: z.string().min(1),
  });

export const artifactSendPromptInputSchema = z.object({
  artifactId: z.string().min(1),
  prompt: z.string().trim().min(1).max(ARTIFACT_PROMPT_MAX_LENGTH),
  conversation: artifactPromptConversationSchema.optional(),
});

export const artifactAgentInputSchema = z.object({
  agentId: z.string().min(1),
});

export const artifactPromptChoiceInputSchema = z
  .object({
    id: z.string().min(1),
    pair: sessionPairSchema.nullable(),
  })
  .merge(sessionChoiceReferencesSchema);

export const artifactSendPromptResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    agentId: z.string(),
    sessionId: z.string().nullable(),
  }),
  z.object({
    ok: z.literal(false),
    reason: z.enum([
      "not-allowed",
      "agent-unreachable",
      "spend-limit",
      "profile-unavailable",
    ]),
  }),
]);

export const artifactCallAgentApiResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    status: z.number().int(),
    contentType: z.string().nullable(),
    body: z.string(),
  }),
  z.object({
    ok: z.literal(false),
    reason: artifactApiFailureReasonSchema,
  }),
]);
