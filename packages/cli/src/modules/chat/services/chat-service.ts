import { randomUUID } from "node:crypto";
import {
  platformPromptAcceptedParamsSchema,
  PROMPT_QUEUE_FULL_CODE,
  SessionMode,
  SessionType,
  type SessionView,
} from "api-server-api";
import { err, ok, type Result } from "../../../result.js";
import type { CompatService, ConfigService } from "../../cli/index.js";
import type { TokenProvider } from "../../auth/index.js";
import {
  resolveAgent,
  type AgentService,
  type ResolveError,
} from "../../agent/index.js";
import {
  checkActiveHost,
  type PreflightError,
} from "../../shared/preflight.js";
import type { ChatStrategy, SessionsPort } from "./sessions-service.js";
import { noModelHint, stallLine, type SessionChoices } from "./run-service.js";
import {
  connectRun,
  initializeAcp,
  type JsonRpcError,
  type RunConnection,
} from "../infrastructure/acp-run-connection.js";
import { acpUrl } from "../infrastructure/acp-session-client.js";
import type { ChatConsole } from "../infrastructure/chat-console.js";
import { createStepLog, isFinished } from "../domain/session-steps.js";
import {
  chosenOption,
  dim,
  headerLines,
  historyLines,
  permissionLines,
  permissionPrompt,
  permissionQuestionOf,
  toolLine,
  warn,
  type PermissionQuestion,
} from "../domain/chat-lines.js";
import {
  RECONNECT_BACKOFF_MS,
  RECONNECT_GIVE_UP_MS,
} from "../domain/reconnect-backoff.js";

export type BootstrapError = PreflightError | ResolveError;

export interface BootstrapContext {
  host: string;
  token: string;
  agentId: string;
}

export interface BootstrapDeps {
  compatService: CompatService;
  configService: ConfigService;
  tokenProvider: TokenProvider;
  createAgentService: (host: string) => AgentService;
}

export async function bootstrapAgent(
  deps: BootstrapDeps,
  agentRef: string,
  serverFlag?: string,
): Promise<Result<BootstrapContext, BootstrapError>> {
  const host = await checkActiveHost(deps, serverFlag);
  if (!host.ok) return host;

  const resolved = await resolveAgent(
    deps.createAgentService(host.value),
    agentRef,
  );
  if (!resolved.ok) return resolved;

  const tok = await deps.tokenProvider.getValidAccessToken(host.value);
  if (!tok.ok) return err({ kind: "auth-required", reason: tok.error.kind });

  return ok({ host: host.value, token: tok.value, agentId: resolved.value.id });
}

export type ChatError =
  | BootstrapError
  | { kind: "not-a-tty" }
  | { kind: "agent-unreachable"; why: string | null }
  | { kind: "session-failed"; reason: string }
  | { kind: "no-chat-session" };

export interface ChatEnd {
  sessionId: string | null;
  turnRunning: boolean;
  disconnected: string | null;
}

export interface ChatService {
  run(input: {
    agentRef: string;
    serverFlag?: string;
    strategy: ChatStrategy;
    choices?: SessionChoices;
  }): Promise<Result<ChatEnd, ChatError>>;
  listSessions(input: {
    agentRef: string;
    serverFlag?: string;
  }): Promise<Result<readonly SessionView[], ChatError>>;
}

const SYNTHETIC_EGRESS_PREFIX = "_egress:";

interface PendingPermission {
  rpcId: number | string;
  question: PermissionQuestion;
}

function sessionIdOf(params: unknown): string | null {
  const sid = (params as { sessionId?: unknown } | null)?.sessionId;
  return typeof sid === "string" ? sid : null;
}

function updateKindOf(params: unknown): string | null {
  const update = (params as { update?: { sessionUpdate?: unknown } } | null)
    ?.update;
  return typeof update?.sessionUpdate === "string"
    ? update.sessionUpdate
    : null;
}

function agentTextOf(params: unknown): string | null {
  const update = (params as { update?: Record<string, unknown> } | null)
    ?.update;
  if (update?.sessionUpdate !== "agent_message_chunk") return null;
  const content = update.content as { type?: unknown; text?: unknown } | null;
  return content?.type === "text" && typeof content.text === "string"
    ? content.text
    : null;
}

function refusalOf(error: JsonRpcError): string {
  const queueFull =
    (error.data as { code?: unknown } | undefined)?.code ===
    PROMPT_QUEUE_FULL_CODE;
  return queueFull
    ? "the session's prompt queue is full; try again later"
    : `${error.message}${noModelHint(error)}`;
}

const isClosed = (error: JsonRpcError): boolean =>
  error.message === "connection closed";

/**
 * UNIT_BOUNDARY_DESCRIPTION: `dam chat`, a chat Session with an agent from
 * the person's own terminal, spoken over the agent's ACP relay as the web
 * chat speaks it. Nothing runs on the machine but the agent's own harness:
 * the person sends prompts, reads the reply as it streams and sees each tool
 * call as one line. A new chat is a regular chat Session, made on the first
 * prompt so leaving at once leaves nothing behind; `--continue` and `--resume`
 * load one and show its last steps. A permission request on this Session is
 * asked at the prompt and answered by number; one answered elsewhere, in the
 * web chat or by `dam approval`, is dropped from the prompt when its tool call
 * moves on. Ctrl+C stops a running turn and leaves only at an empty prompt.
 * A dropped connection is dialled again with backoff and a fresh token, and
 * the Session loaded again; text the agent wrote in between is not repeated.
 */
export function createChatService(deps: {
  compatService: CompatService;
  configService: ConfigService;
  tokenProvider: TokenProvider;
  createAgentService: (host: string) => AgentService;
  createSessionsPort: (host: string, token: string) => SessionsPort;
  openConsole: () => ChatConsole;
  whyNotStarted?: (ctx: BootstrapContext) => Promise<string | null>;
  isTty: boolean;
  reconnectBackoffMs?: readonly number[];
}): ChatService {
  async function bootstrap(agentRef: string, serverFlag?: string) {
    const ctx = await bootstrapAgent(deps, agentRef, serverFlag);
    if (!ctx.ok) return ctx;
    return ok({
      ...ctx.value,
      sessions: deps.createSessionsPort(ctx.value.host, ctx.value.token),
    });
  }

  async function startingSession(
    sessions: SessionsPort,
    agentId: string,
    strategy: ChatStrategy,
  ): Promise<Result<string | null, ChatError>> {
    if (strategy.kind === "new") return ok(null);
    if (strategy.kind === "resume") return ok(strategy.sessionId);
    const latest = await sessions.latestChat(agentId);
    if (!latest.ok)
      return err({ kind: "session-failed", reason: latest.error.reason });
    if (latest.value === null) return err({ kind: "no-chat-session" });
    return ok(latest.value);
  }

  return {
    async listSessions(input) {
      const ctx = await bootstrap(input.agentRef, input.serverFlag);
      if (!ctx.ok) return ctx;
      const result = await ctx.value.sessions.list(ctx.value.agentId);
      if (!result.ok)
        return err({
          kind: "session-failed" as const,
          reason: result.error.reason,
        });
      return result;
    },

    async run(input) {
      if (!deps.isTty) return err({ kind: "not-a-tty" });

      const ctx = await bootstrap(input.agentRef, input.serverFlag);
      if (!ctx.ok) return ctx;
      const { host, agentId, sessions } = ctx.value;
      const start = await startingSession(sessions, agentId, input.strategy);
      if (!start.ok) return start;

      let sessionId = start.value;
      let conn: RunConnection | null = null;
      let replay: ReturnType<typeof createStepLog> | null = null;
      let live = createStepLog();
      let running = 0;
      let leaving = false;
      let reconnecting = false;
      const permissions: PendingPermission[] = [];
      const stalls = new Set<string>();
      let screen: ChatConsole | null = null;
      let finish: (end: ChatEnd) => void = () => {};
      const ended = new Promise<ChatEnd>((resolve) => {
        finish = resolve;
      });

      const showPermission = (): void => {
        const head = permissions[0];
        if (!screen || !head) return;
        for (const line of permissionLines(head.question)) screen.line(line);
        screen.prompt(permissionPrompt(head.question));
      };

      const idlePrompt = (): void => {
        if (!screen || leaving || reconnecting) return;
        if (permissions.length > 0) return showPermission();
        if (running === 0) screen.prompt();
      };

      const onUpdate = (params: unknown): void => {
        if (replay) {
          replay.apply(params);
          return;
        }
        if (!screen) return;
        const text = agentTextOf(params);
        if (text !== null) {
          screen.write(text);
          return;
        }
        const kind = updateKindOf(params);
        if (kind !== "tool_call" && kind !== "tool_call_update") return;
        const change = live.apply(params);
        if (change?.step.kind !== "tool") return;
        const step = change.step;
        const answered = permissions.findIndex(
          (p) => p.question.toolCallId === step.toolCallId,
        );
        if (answered >= 0 && step.status !== "pending") {
          permissions.splice(answered, 1);
          screen.line(dim("  the request was answered elsewhere"));
          if (answered === 0) idlePrompt();
        }
        if (change.added) screen.line(toolLine(step), step.toolCallId);
        else if (isFinished(step))
          screen.replace(step.toolCallId, toolLine(step));
      };

      const onNotification = (method: string, params: unknown): void => {
        if (sessionIdOf(params) !== sessionId || sessionId === null) return;
        if (method === "session/update") {
          onUpdate(params);
          return;
        }
        if (method === "platform/promptAccepted" && screen) {
          const parsed = platformPromptAcceptedParamsSchema.safeParse(params);
          if (parsed.success && parsed.data.queued)
            screen.line(dim("  queued behind the running turn"));
        }
      };

      const onPermissionRequest = (request: {
        rpcId: number | string;
        params: unknown;
      }): void => {
        const sid = sessionIdOf(request.params);
        const question = permissionQuestionOf(request.params);
        if (
          sid === sessionId &&
          sid !== null &&
          !sid.startsWith(SYNTHETIC_EGRESS_PREFIX) &&
          question !== null
        ) {
          permissions.push({ rpcId: request.rpcId, question });
          if (permissions.length === 1) showPermission();
          return;
        }
        if (sid !== sessionId && !sid?.startsWith(SYNTHETIC_EGRESS_PREFIX))
          return;
        const line = stallLine(agentId, request);
        if (stalls.has(line) || !screen) return;
        stalls.add(line);
        screen.line(
          warn(`  ${line.replace(/^run stalled/, "the turn waits")}`),
        );
      };

      const dial = async (token: string): Promise<RunConnection | null> => {
        let next: RunConnection;
        try {
          next = await connectRun({
            url: acpUrl(host, agentId, token),
            onNotification,
            onPermissionRequest,
          });
        } catch {
          return null;
        }
        const init = await initializeAcp(next, "platform-cli-chat");
        if (!init.ok) {
          next.close();
          return null;
        }
        return next;
      };

      const load = async (
        target: RunConnection,
        id: string,
      ): Promise<JsonRpcError | null> => {
        const loaded = await target.request("session/load", {
          sessionId: id,
          cwd: ".",
          mcpServers: [],
          _meta: { platform: { tail: true } },
        });
        return loaded.ok ? null : loaded.error;
      };

      const leave = (disconnected: string | null = null): void => {
        if (leaving) return;
        leaving = true;
        for (const p of permissions)
          conn?.respond(p.rpcId, { outcome: { outcome: "cancelled" } });
        permissions.length = 0;
        conn?.close();
        screen?.close();
        finish({ sessionId, turnRunning: running > 0, disconnected });
      };

      const reconnect = async (): Promise<void> => {
        if (leaving || reconnecting) return;
        reconnecting = true;
        running = 0;
        permissions.length = 0;
        screen?.line(warn("Connection lost; reconnecting to the same chat"));
        const backoff = deps.reconnectBackoffMs ?? RECONNECT_BACKOFF_MS;
        const giveUpAt = Date.now() + RECONNECT_GIVE_UP_MS;
        for (let attempt = 0; !leaving; attempt++) {
          if (Date.now() >= giveUpAt) {
            leave("the agent could not be reached again");
            return;
          }
          const delay = backoff[Math.min(attempt, backoff.length - 1)]!;
          await new Promise((resolve) => setTimeout(resolve, delay));
          if (leaving) return;
          const tok = await deps.tokenProvider.getValidAccessToken(host);
          if (!tok.ok) {
            if (tok.error.kind === "refresh-transient") continue;
            leave(`cannot refresh the sign-in: ${tok.error.kind}`);
            return;
          }
          const next = await dial(tok.value);
          if (next === null) continue;
          if (sessionId !== null) {
            replay = createStepLog();
            const failed = await load(next, sessionId);
            replay = null;
            if (failed !== null && !isClosed(failed)) {
              next.close();
              leave(`the chat could not be loaded again: ${failed.message}`);
              return;
            }
            if (failed !== null) continue;
          }
          conn = next;
          live = createStepLog();
          watchDrop(next);
          reconnecting = false;
          screen?.line(dim("Reconnected"));
          idlePrompt();
          return;
        }
      };

      const watchDrop = (target: RunConnection): void => {
        void target.closed.then(() => {
          if (conn === target && !leaving) void reconnect();
        });
      };

      const ensureSession = async (
        target: RunConnection,
      ): Promise<string | null> => {
        if (sessionId !== null) return sessionId;
        const created = await target.request("session/new", {
          cwd: ".",
          mcpServers: [],
          _meta: {
            platform: {
              mode: SessionMode.Chat,
              type: SessionType.Regular,
              ...(input.choices && { ...input.choices, follows: null }),
            },
          },
        });
        if (!created.ok) {
          if (!isClosed(created.error))
            screen?.line(
              warn(`The chat could not start: ${refusalOf(created.error)}`),
            );
          return null;
        }
        const sid = (created.result as { sessionId?: unknown } | null)
          ?.sessionId;
        if (typeof sid !== "string" || sid === "") {
          screen?.line(warn("The agent returned no session id"));
          return null;
        }
        sessionId = sid;
        return sid;
      };

      let creating: Promise<string | null> | null = null;
      const sessionFor = (target: RunConnection): Promise<string | null> => {
        if (sessionId !== null) return Promise.resolve(sessionId);
        creating ??= ensureSession(target).finally(() => {
          creating = null;
        });
        return creating;
      };

      const send = async (text: string): Promise<void> => {
        const target = conn;
        if (target === null || reconnecting) {
          screen?.line(dim("  not connected; the prompt was not sent"));
          return;
        }
        running += 1;
        const sid = await sessionFor(target);
        if (sid === null) {
          running = Math.max(0, running - 1);
          idlePrompt();
          return;
        }
        const outcome = await target.request("session/prompt", {
          sessionId: sid,
          prompt: [{ type: "text", text }],
          _meta: { platform: { promptId: randomUUID(), surface: "cli" } },
        });
        if (conn !== target) return;
        running = Math.max(0, running - 1);
        if (!outcome.ok && !isClosed(outcome.error))
          screen?.line(warn(`The prompt failed: ${refusalOf(outcome.error)}`));
        if (outcome.ok && running === 0) live = createStepLog();
        idlePrompt();
      };

      const first = await dial(ctx.value.token);
      if (first === null)
        return err({
          kind: "agent-unreachable",
          why: (await deps.whyNotStarted?.(ctx.value)) ?? null,
        });
      if (sessionId !== null) {
        replay = createStepLog();
        const failed = await load(first, sessionId);
        const history = replay.steps;
        replay = null;
        if (failed !== null) {
          first.close();
          return err({
            kind: "session-failed",
            reason: `session '${sessionId}' could not be loaded: ${failed.message}`,
          });
        }
        conn = first;
        screen = deps.openConsole();
        for (const line of headerLines(input.agentRef, sessionId))
          screen.line(line);
        for (const line of historyLines(history)) screen.line(line);
      } else {
        conn = first;
        screen = deps.openConsole();
        for (const line of headerLines(input.agentRef, null)) screen.line(line);
      }
      watchDrop(first);

      screen.onLine((line) => {
        const head = permissions[0];
        if (head) {
          const optionId = chosenOption(line, head.question);
          if (optionId === null) {
            showPermission();
            return;
          }
          permissions.shift();
          conn?.respond(head.rpcId, {
            outcome: { outcome: "selected", optionId },
          });
          idlePrompt();
          return;
        }
        const text = line.trim();
        if (text === "/exit" || text === "/quit") {
          leave();
          return;
        }
        if (text === "") {
          idlePrompt();
          return;
        }
        void send(line);
      });
      screen.onInterrupt((typing) => {
        if (permissions.length > 0 || running > 0) {
          for (const p of permissions.splice(0))
            conn?.respond(p.rpcId, { outcome: { outcome: "cancelled" } });
          if (sessionId !== null) conn?.notify("session/cancel", { sessionId });
          screen?.line(dim("  stopping the turn"));
          return;
        }
        if (typing) {
          screen?.clearInput();
          return;
        }
        leave();
      });
      screen.onClose(() => leave());
      idlePrompt();

      return ok(await ended);
    },
  };
}
