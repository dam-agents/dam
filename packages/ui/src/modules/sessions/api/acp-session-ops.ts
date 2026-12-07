import type { ClientConnection } from "@agentclientprotocol/sdk";
import {
  type Session,
  type SessionListCursor,
  type SessionListQuery,
  sessionMatchesQuery,
} from "agent-runtime-api";
import {
  type PlatformUndeliveredPrompt,
  type PromptBlock,
  SessionMode,
  SessionType,
  type SessionView,
} from "api-server-api";

import { openInitializedConnection } from "../../acp/acp.js";
import { agentTrpc } from "../../agents/agent-trpc.js";

async function withConnection<T>(
  agentId: string,
  fn: (conn: ClientConnection) => Promise<T>,
): Promise<T> {
  const { connection, ws } = await openInitializedConnection(
    agentId,
    () => {},
    {
      clientInfo: { name: "platform-ui-sessions", version: "1.0.0" },
    },
  );
  try {
    return await fn(connection);
  } finally {
    try {
      ws.close();
    } catch {}
  }
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function byRecencyThenId(a: SessionView, b: SessionView): number {
  return (
    compareCodeUnits(b.updatedAt ?? b.createdAt, a.updatedAt ?? a.createdAt) ||
    compareCodeUnits(a.sessionId, b.sessionId)
  );
}

const SESSION_TYPE: Record<Session["type"], SessionType> = {
  regular: SessionType.Regular,
  channel_slack: SessionType.ChannelSlack,
  channel_telegram: SessionType.ChannelTelegram,
  schedule_cron: SessionType.ScheduleCron,
  schedule_once: SessionType.ScheduleOnce,
  cli_run: SessionType.CliRun,
  invocation: SessionType.Invocation,
  artifact: SessionType.Artifact,
};

const SESSION_MODE: Record<Session["mode"], SessionMode> = {
  chat: SessionMode.Chat,
  terminal: SessionMode.Terminal,
};

function toSessionViewFromApi(agentId: string, s: Session): SessionView {
  return {
    sessionId: s.sessionId,
    agentId,
    type: SESSION_TYPE[s.type],
    mode: SESSION_MODE[s.mode],
    createdAt: s.createdAt,
    scheduleId: s.scheduleId,
    ...(s.continuedScheduleIds !== undefined && {
      continuedScheduleIds: s.continuedScheduleIds,
    }),
    initialization: s.initialization ?? null,
    ...(s.purpose !== undefined && { purpose: s.purpose }),
    threadTs: s.threadTs,
    title: s.title,
    ...(s.customTitle !== undefined && { customTitle: s.customTitle }),
    ...(s.autoTitle !== undefined && { autoTitle: s.autoTitle }),
    updatedAt: s.updatedAt,
    running: s.running,
    seenAt: s.seenAt,
    runStartedAt: s.runStartedAt,
    runTotalMs: s.runTotalMs,
    runCount: s.runCount,
    harness: s.harness ?? null,
    provider: s.provider ?? null,
    model: s.model ?? null,
    ...(s.settings && { settings: s.settings }),
    ...(s.follows !== undefined && { follows: s.follows }),
    ...(s.repositories?.length ? { repositories: s.repositories } : {}),
    ...(s.startedBy !== undefined && { startedBy: s.startedBy }),
    ...(s.failed && { failed: true }),
    ...(s.lastPrompts !== undefined && { lastPrompts: s.lastPrompts }),
  };
}

export interface SessionViewPage {
  sessions: SessionView[];
  nextCursor: SessionListCursor | null;
  hiddenByBrowser?: number;
}

export async function listAgentSessionPage(
  agentId: string,
  query: SessionListQuery = {},
): Promise<SessionViewPage> {
  const page = await agentTrpc(agentId).sessions.list.query(query);
  const sessions = page.sessions
    .map((s) => toSessionViewFromApi(agentId, s))
    .filter((s) => sessionMatchesQuery(s, query))
    .sort(byRecencyThenId);
  const hiddenByBrowser = page.sessions.length - sessions.length;
  return {
    sessions,
    nextCursor: page.nextCursor ?? null,
    ...(hiddenByBrowser > 0 && { hiddenByBrowser }),
  };
}

export async function findAgentSession(
  agentId: string,
  sessionId: string,
): Promise<SessionView | null> {
  const { sessions } = await listAgentSessionPage(agentId, {
    sessionId,
    limit: 1,
  });
  return sessions[0] ?? null;
}

export async function reloadAgentSessionHistory(
  agentId: string,
  sessionId: string,
): Promise<void> {
  await withConnection(agentId, (conn) =>
    conn.agent.request("platform/reloadHistory", { sessionId }),
  );
}

export async function deleteAgentSession(
  agentId: string,
  sessionId: string,
): Promise<void> {
  await withConnection(agentId, (conn) =>
    conn.agent.request("platform/deleteSession", { sessionId }),
  );
}

export async function updateQueuedPrompt(
  agentId: string,
  sessionId: string,
  promptId: string,
  prompt: PromptBlock[],
): Promise<void> {
  await withConnection(agentId, (conn) =>
    conn.agent.request("platform/updateQueued", {
      sessionId,
      promptId,
      prompt,
    }),
  );
}

export async function steerQueuedPrompt(
  agentId: string,
  sessionId: string,
  promptId: string,
): Promise<void> {
  await withConnection(agentId, (conn) =>
    conn.agent.request("platform/steerQueued", { sessionId, promptId }),
  );
}

export async function removeQueuedPrompt(
  agentId: string,
  sessionId: string,
  promptId: string,
): Promise<void> {
  await withConnection(agentId, (conn) =>
    conn.agent.request("platform/removeQueued", { sessionId, promptId }),
  );
}

export async function setAgentSessionTitle(
  agentId: string,
  sessionId: string,
  title: string | null,
): Promise<void> {
  await agentTrpc(agentId).sessions.setTitle.mutate({ sessionId, title });
}

export async function forgetUndeliveredPrompt(
  agentId: string,
  sessionId: string,
  id: string,
): Promise<void> {
  await withConnection(agentId, (conn) =>
    conn.agent.request("platform/forgetUndelivered", { sessionId, id }),
  );
}

export async function handOverUndelivered(
  agentId: string,
  sessionId: string,
  prompts: PlatformUndeliveredPrompt[],
): Promise<void> {
  if (prompts.length === 0) return;
  await withConnection(agentId, (conn) =>
    conn.agent.request("platform/recordUndelivered", { sessionId, prompts }),
  );
}

export async function readSessionHistory(
  agentId: string,
  sessionId: string,
  tail: number,
): Promise<readonly string[]> {
  return (await agentTrpc(agentId).sessions.history.query({ sessionId, tail }))
    .frames;
}
