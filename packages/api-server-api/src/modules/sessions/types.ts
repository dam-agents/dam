import type {
  Sender,
  SessionPurpose,
  SessionRepository,
} from "agent-runtime-api";
import { z } from "zod";

export const SessionType = {
  Regular: "regular",
  ChannelSlack: "channel_slack",
  ChannelTelegram: "channel_telegram",
  ScheduleCron: "schedule_cron",
  ScheduleOnce: "schedule_once",
  CliRun: "cli_run",
  Invocation: "invocation",
  Artifact: "artifact",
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
