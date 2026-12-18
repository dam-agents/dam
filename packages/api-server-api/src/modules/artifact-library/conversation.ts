import { z } from "zod";

import { SessionType } from "../sessions/types.js";
import { pageConversationNameSchema } from "./page-conversation-key.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: why a page's conversation is not available, as
 * the page is told. The server knows some of these reasons, and the app that
 * shows the page knows the others: the feature is off, the page is not
 * sealed, a share link, a snapshot and too many open conversations. A flag
 * never gates an endpoint, so only the app refuses by the feature and by
 * how it rendered the page.
 */
export const pageConversationRefusalSchema = z.enum([
  "feature-off",
  "not-sealed",
  "share-link",
  "snapshot",
  "past-version",
  "agent-gone",
  "agent-unreachable",
  "spend-limit",
  "profile-unavailable",
  "too-many-open",
  "invalid-request",
]);

export type PageConversationRefusal = z.infer<
  typeof pageConversationRefusalSchema
>;

const serverRefusalSchema = pageConversationRefusalSchema.exclude([
  "feature-off",
  "not-sealed",
  "share-link",
  "snapshot",
  "too-many-open",
]);

const refusedSchema = z.object({
  ok: z.literal(false),
  reason: serverRefusalSchema,
});

export const artifactOpenConversationInputSchema = z.object({
  artifactId: z.string().min(1),
  conversation: pageConversationNameSchema,
  version: z.number().int().positive().optional(),
});

export const artifactListConversationsInputSchema = z.object({
  artifactId: z.string().min(1),
  version: z.number().int().positive().optional(),
});

/**
 * UNIT_BOUNDARY_DESCRIPTION: the `_meta.platform` of the `session/new` that
 * starts a Page Conversation with its first message. The server builds all
 * of it: the key and the title, and the pair the page runs on with its
 * model named, so the browser sends it as it is. A pair that follows the
 * agent's channel pair is marked with `follows`. Only an agent whose runtime
 * routes no Session Pairs gets no pair.
 */
export const pageConversationStartSchema = z.object({
  platform: z.object({
    type: z.literal(SessionType.PageConversation),
    threadTs: z.string(),
    customTitle: z.string(),
    harness: z.string().optional(),
    provider: z.string().optional(),
    model: z.string().optional(),
    settings: z.record(z.string(), z.string()).optional(),
    follows: z.literal("channel").optional(),
  }),
});

export const artifactOpenConversationResultSchema = z.union([
  z.object({
    ok: z.literal(true),
    agentId: z.string(),
    sessionId: z.string(),
  }),
  z.object({
    ok: z.literal(true),
    agentId: z.string(),
    sessionId: z.null(),
    start: pageConversationStartSchema,
  }),
  refusedSchema,
]);

/**
 * UNIT_BOUNDARY_DESCRIPTION: one conversation in a page's list. `title` is
 * the start of the owner's first message in it, up to 80 characters, so a
 * page can show a list of chats a person reads. It is never a title the
 * harness gave, which can sum up tool output that a page must not read. It is
 * null when the agent's runtime is too old to give it.
 */
export const pageConversationEntrySchema = z.object({
  name: pageConversationNameSchema,
  sessionId: z.string(),
  updatedAt: z.string(),
  title: z.string().nullable(),
});

export const artifactListConversationsResultSchema = z.discriminatedUnion(
  "ok",
  [
    z.object({
      ok: z.literal(true),
      agentId: z.string(),
      conversations: z.array(pageConversationEntrySchema),
    }),
    refusedSchema,
  ],
);

export type ArtifactOpenConversationInput = z.infer<
  typeof artifactOpenConversationInputSchema
>;
export type ArtifactListConversationsInput = z.infer<
  typeof artifactListConversationsInputSchema
>;
export type PageConversationStart = z.infer<typeof pageConversationStartSchema>;
export type PageConversationEntry = z.infer<typeof pageConversationEntrySchema>;
export type ArtifactOpenConversationResult = z.infer<
  typeof artifactOpenConversationResultSchema
>;
export type ArtifactListConversationsResult = z.infer<
  typeof artifactListConversationsResultSchema
>;
