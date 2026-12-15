import { sessionTitleSchema } from "agent-runtime-api";
import { z } from "zod";

export const AGENT_SESSIONS_LIST_DEFAULT = 20;
export const AGENT_SESSIONS_LIST_MAX = 50;
export const SESSION_MESSAGE_MAX_LENGTH = 20_000;

const agentId = z.string().min(1);
const sessionId = z.string().min(1).max(256);

export const agentSessionsListInputSchema = z.object({
  agentId,
  runningOnly: z.boolean().optional(),
  limit: z.number().int().min(1).max(AGENT_SESSIONS_LIST_MAX).optional(),
});

export const sessionRenameInputSchema = z.object({
  agentId,
  sessionId,
  title: sessionTitleSchema.nullable(),
});

export const sessionSendMessageInputSchema = z.object({
  agentId,
  sessionId,
  text: z.string().min(1).max(SESSION_MESSAGE_MAX_LENGTH),
  fromSessionId: sessionId.optional(),
});
