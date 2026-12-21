import { z } from "zod";

import type { PageConversationRefusal } from "./conversation.js";
import { pageConversationNameSchema } from "./page-conversation-key.js";
import {
  ARTIFACT_PROMPT_MAX_LENGTH,
  type ARTIFACT_RESPONSE_TYPE,
  artifactPromptConversationSchema,
} from "./prompt.js";

export const ARTIFACT_CONVERSATION_TYPE = "artifact.conversation";
export const ARTIFACT_CONVERSATION_EVENT_TYPE = "artifact.conversation.event";
export const PAGE_CONVERSATION_CURSOR_MAX_LENGTH = 1024;

export const pageConversationTextSchema = z
  .string()
  .max(ARTIFACT_PROMPT_MAX_LENGTH)
  .refine((text) => text.trim() !== "");

export const artifactConversationEnvelopeSchema = z.object({
  type: z.literal(ARTIFACT_CONVERSATION_TYPE),
  id: z.string().min(1).max(64),
});

const named = artifactConversationEnvelopeSchema.extend({
  conversation: pageConversationNameSchema,
});

/**
 * UNIT_BOUNDARY_DESCRIPTION: a page's call on one of its conversations, as
 * the app reads it from the page's frame. A call names its conversation only
 * by the name the page chose; the app asks the server which Session that is,
 * so nothing a page posts can name a Session. Parsing keeps only the fields
 * named here.
 */
export const artifactConversationMessageSchema = z.discriminatedUnion("op", [
  named.extend({ op: z.literal("open") }),
  named.extend({ op: z.literal("send"), text: pageConversationTextSchema }),
  named.extend({
    op: z.literal("history"),
    before: z.string().min(1).max(PAGE_CONVERSATION_CURSOR_MAX_LENGTH),
  }),
  named.extend({ op: z.literal("stop") }),
  named.extend({ op: z.literal("close") }),
  artifactConversationEnvelopeSchema.extend({ op: z.literal("list") }),
]);

export type ArtifactConversationMessage = z.infer<
  typeof artifactConversationMessageSchema
>;

export const pageMessageSchema = z.object({
  id: z.string(),
  role: z.enum(["user", "agent"]),
  text: z.string(),
  streaming: z.boolean(),
  at: z.string().nullable(),
});

export const pageStepKindSchema = z.enum([
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "other",
]);

export const pageStepSchema = z.object({
  id: z.string(),
  messageId: z.string(),
  title: z.string(),
  kind: pageStepKindSchema,
  status: z.enum(["pending", "running", "done", "failed", "cancelled"]),
});

export const pageQueueItemSchema = z.object({
  promptId: z.string(),
  text: z.string(),
});

export const pageConversationStateSchema = z.enum([
  "idle",
  "working",
  "waiting-approval",
  "failed",
  "stopped",
]);

export const pageConversationHistorySchema = z.object({
  messages: z.array(pageMessageSchema),
  steps: z.array(pageStepSchema),
  older: z.string().nullable(),
});

export const pageConversationViewSchema = pageConversationHistorySchema.extend({
  queue: z.array(pageQueueItemSchema),
  state: pageConversationStateSchema,
});

export const pageConversationSentSchema = z.object({
  promptId: z.string(),
  queued: z.boolean(),
});

export const pageConversationListedSchema = z.object({
  name: artifactPromptConversationSchema,
  updatedAt: z.string(),
  title: z.string().nullable(),
});

export const pageConversationEventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("message"), message: pageMessageSchema }),
  z.object({ kind: z.literal("step"), step: pageStepSchema }),
  z.object({ kind: z.literal("queue"), queue: z.array(pageQueueItemSchema) }),
  z.object({ kind: z.literal("state"), state: pageConversationStateSchema }),
]);

export type PageMessage = z.infer<typeof pageMessageSchema>;
export type PageStep = z.infer<typeof pageStepSchema>;
export type PageQueueItem = z.infer<typeof pageQueueItemSchema>;
export type PageConversationState = z.infer<typeof pageConversationStateSchema>;
export type PageConversationHistory = z.infer<
  typeof pageConversationHistorySchema
>;
export type PageConversationView = z.infer<typeof pageConversationViewSchema>;
export type PageConversationSent = z.infer<typeof pageConversationSentSchema>;
export type PageConversationListed = z.infer<
  typeof pageConversationListedSchema
>;
export type PageConversationEvent = z.infer<typeof pageConversationEventSchema>;

/**
 * UNIT_BOUNDARY_DESCRIPTION: what the app answers a page's conversation call
 * with, under the call's id: `open` gives the conversation as it is now,
 * `history` a page of it before a cursor, `send` the prompt's id and whether
 * it waits in the queue, `list` the page's conversations of its owner, each
 * with its name, the start of its first message as its title and when it
 * last changed, and `stop` and `close` nothing. A call that cannot be served gets the reason
 * the page is told.
 */
export type ArtifactConversationResult =
  | ({ ok: true } & PageConversationView)
  | ({ ok: true } & PageConversationHistory)
  | ({ ok: true } & PageConversationSent)
  | { ok: true; conversations: PageConversationListed[] }
  | { ok: true }
  | { ok: false; reason: PageConversationRefusal };

export type ArtifactConversationResponseMessage = {
  type: typeof ARTIFACT_RESPONSE_TYPE;
  id: string;
} & ArtifactConversationResult;

export type ArtifactConversationEventMessage = {
  type: typeof ARTIFACT_CONVERSATION_EVENT_TYPE;
  conversation: string;
} & PageConversationEvent;
