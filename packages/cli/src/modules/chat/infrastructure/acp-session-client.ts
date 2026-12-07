import { SessionMode, SessionType, type SessionView } from "api-server-api";

import { wsUrl } from "../../shared/ws-url.js";
import {
  connectRun,
  initializeAcp,
  type RpcOutcome,
  type RunConnection,
} from "./acp-run-connection.js";

const TIMEOUT_MS = 120_000;

interface PlatformMeta {
  mode?: string;
  type?: string;
  scheduleId?: string;
  threadTs?: string;
  createdAt?: string;
  running?: boolean;
  seenAt?: string;
  runStartedAt?: string;
  runTotalMs?: number;
  runCount?: number;
}

export interface ListedSession {
  sessionId: string;
  title?: string | null;
  updatedAt?: string | null;
  _meta?: { platform?: PlatformMeta };
}

export function acpUrl(host: string, agentId: string, token: string): string {
  return wsUrl(host, `/api/agents/${encodeURIComponent(agentId)}/acp`, token);
}

export function toSessionView(agentId: string, s: ListedSession): SessionView {
  const p = s._meta?.platform;
  return {
    sessionId: s.sessionId,
    agentId,
    type: (p?.type as SessionType) ?? SessionType.Regular,
    mode: p
      ? ((p.mode as SessionMode) ?? SessionMode.Chat)
      : SessionMode.Terminal,
    createdAt: p?.createdAt ?? s.updatedAt ?? new Date(0).toISOString(),
    scheduleId: p?.scheduleId ?? null,
    threadTs: p?.threadTs ?? null,
    title: s.title ?? null,
    updatedAt: s.updatedAt ?? null,
    running: p?.running ?? false,
    seenAt: p?.seenAt ?? null,
    runStartedAt: p?.runStartedAt ?? null,
    runTotalMs: p?.runTotalMs ?? null,
    runCount: p?.runCount ?? null,
  };
}

async function withConnection<T>(
  url: string,
  timeoutMs: number,
  fn: (
    request: (method: string, params: unknown) => Promise<unknown>,
  ) => Promise<T>,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let conn: RunConnection | undefined;
  let rejectOnTimeout: ((err: Error) => void) | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    rejectOnTimeout = reject;
  });
  const resetTimeout = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      rejectOnTimeout?.(
        new Error(
          `ACP connection timed out after ${timeoutMs / 1000}s of inactivity`,
        ),
      );
      conn?.close();
    }, timeoutMs);
  };

  conn = await connectRun({
    url,
    onPermissionRequest: () => {},
    onNotification: (method) => {
      if (method === "session/update") resetTimeout();
    },
  });
  resetTimeout();

  const unwrap = (outcome: RpcOutcome): unknown => {
    if (outcome.ok) return outcome.result;
    throw new Error(
      outcome.error.code === -32000 &&
        outcome.error.message === "connection closed"
        ? "ACP connection closed"
        : outcome.error.message,
    );
  };

  try {
    return await Promise.race([
      (async () => {
        unwrap(await initializeAcp(conn, "platform-cli-sessions"));
        return await fn((method, params) =>
          conn.request(method, params).then(unwrap),
        );
      })(),
      timedOut,
    ]);
  } finally {
    clearTimeout(timer);
    conn.close();
  }
}

export interface AcpSessionClient {
  list(agentId: string): Promise<SessionView[]>;
  setMode(agentId: string, sessionId: string, mode: SessionMode): Promise<void>;
}

export function createAcpSessionClient(opts: {
  host: string;
  token: string;
  timeoutMs?: number;
}): AcpSessionClient {
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  return {
    async list(agentId) {
      return withConnection(
        acpUrl(opts.host, agentId, opts.token),
        timeoutMs,
        async (request) => {
          const r = await request("session/list", { cwd: "." });
          if (
            typeof r !== "object" ||
            r === null ||
            !Array.isArray((r as { sessions?: unknown }).sessions)
          )
            throw new Error("invalid session/list response");
          return (r as { sessions: ListedSession[] }).sessions.map((s) =>
            toSessionView(agentId, s),
          );
        },
      );
    },
    async setMode(agentId, sessionId, mode) {
      await withConnection(
        acpUrl(opts.host, agentId, opts.token),
        timeoutMs,
        (request) =>
          request("session/resume", {
            sessionId,
            cwd: ".",
            mcpServers: [],
            _meta: { platform: { mode } },
          }),
      );
    },
  };
}
