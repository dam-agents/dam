import type {
  Sender,
  SessionPurpose,
  SessionRepository,
} from "agent-runtime-api";
import { z } from "zod";
import type {
  agentSessionsListInputSchema,
  sessionRenameInputSchema,
  sessionSendMessageInputSchema,
} from "./schemas.js";

export const SessionType = {
  Regular: "regular",
  ChannelSlack: "channel_slack",
  ChannelTelegram: "channel_telegram",
  ScheduleCron: "schedule_cron",
  ScheduleOnce: "schedule_once",
  CliRun: "cli_run",
  Invocation: "invocation",
  Artifact: "artifact",
  PageConversation: "page_conversation",
} as const;

export type SessionType = (typeof SessionType)[keyof typeof SessionType];

export enum SessionMode {
  Chat = "chat",
  Terminal = "terminal",
}

export const sessionModeSchema = z.enum(SessionMode);

export const AMBIENT_THREAD_KEY_PREFIX = "ambient:";

export function ambientThreadKey(channelId: string): string {
  return `${AMBIENT_THREAD_KEY_PREFIX}${channelId}`;
}

export function isAmbientThreadKey(
  threadKey: string | null | undefined,
): boolean {
  return !!threadKey && threadKey.startsWith(AMBIENT_THREAD_KEY_PREFIX);
}

export function slackThreadKey(channelId: string, threadTs: string): string {
  return `${channelId}:${threadTs}`;
}

export function slackChannelIdFromThreadKey(
  threadKey: string | null | undefined,
): string | null {
  if (!threadKey) return null;
  if (isAmbientThreadKey(threadKey))
    return threadKey.slice(AMBIENT_THREAD_KEY_PREFIX.length) || null;
  const separator = threadKey.lastIndexOf(":");
  if (separator <= 0 || separator === threadKey.length - 1) return null;
  return threadKey.slice(0, separator);
}

export interface SessionView {
  sessionId: string;
  agentId: string;
  type: SessionType;
  mode: SessionMode;
  createdAt: string;
  scheduleId?: string | null;
  continuedScheduleIds?: readonly string[];
  initialization?: boolean | null;
  purpose?: SessionPurpose;
  title?: string | null;
  customTitle?: string | null;
  autoTitle?: string | null;
  updatedAt?: string | null;
  threadTs?: string | null;
  running?: boolean;
  seenAt?: string | null;
  runStartedAt?: string | null;
  runTotalMs?: number | null;
  runCount?: number | null;
  harness?: string | null;
  provider?: string | null;
  model?: string | null;
  settings?: Record<string, string>;
  follows?: "chat" | "channel" | "scheduled" | null;
  repositories?: SessionRepository[];
  startedBy?: Sender;
  failed?: boolean;
  lastPrompts?: readonly { sub: string; at: string }[];
}

export {
  SESSION_CATEGORIES,
  sessionCategoryOf,
  type SessionCategory,
} from "agent-runtime-api";

export type AgentSessionsListInput = z.infer<
  typeof agentSessionsListInputSchema
>;
export type SessionRenameInput = z.infer<typeof sessionRenameInputSchema>;
export type SessionSendMessageInput = z.infer<
  typeof sessionSendMessageInputSchema
>;

/* UNIT_BOUNDARY_DESCRIPTION: one of an Agent's sessions as the platform's list of them tells it: the fields a caller needs to pick one by its id, and nothing about who prompted it or when its owner last read it. */
export interface AgentSessionSummary {
  sessionId: string;
  title: string | null;
  type: SessionType;
  mode: SessionMode;
  running: boolean;
  runStartedAt: string | null;
  createdAt: string;
  lastActivityAt: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: what sending a message into a session answers: it is queued, whether that session was running a turn, and how it will be delivered. `failures` is set when the message names no session of the Agent as its sender, so a failed delivery has nowhere to be reported. */
export interface SessionMessageQueued {
  queued: true;
  sessionId: string;
  running: boolean;
  delivery: string;
  failures?: string;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: an Agent's sessions as the platform reaches them
 * in the Agent's own runtime: the list, a session's title, and a message from
 * one of its sessions into another. The Agent must be running; nothing here
 * wakes it. Each call is on the one Agent its input names, which the
 * procedure decided before the service runs.
 */
export interface AgentSessionsService {
  list(input: AgentSessionsListInput): Promise<{
    sessions: AgentSessionSummary[];
  }>;
  rename(
    input: SessionRenameInput,
  ): Promise<{ sessionId: string; title: string | null }>;
  sendMessage(input: SessionSendMessageInput): Promise<SessionMessageQueued>;
}
