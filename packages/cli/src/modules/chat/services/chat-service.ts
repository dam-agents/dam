import { randomUUID } from "node:crypto";
import {
  platformPromptAcceptedParamsSchema,
  platformReplayTurnMetaSchema,
  platformUndeliveredMetaSchema,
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
import {
  catchUp,
  createStepLog,
  isFinished,
  type CatchUp,
  type StepLog,
} from "../domain/session-steps.js";
import {
  agentText,
  chosenOption,
  dim,
  headerLines,
  historyLines,
  permissionLines,
  permissionPrompt,
  permissionQuestionOf,
  resentLine,
  toolLine,
  undeliveredLine,
  userLine,
  warn,
  type PermissionQuestion,
} from "../domain/chat-lines.js";
import {
  createAgentTextStream,
  shownAgentText,
} from "../domain/renderer-blocks.js";
import {
  RECONNECT_BACKOFF_MS,
  RECONNECT_GIVE_UP_MS,
} from "../domain/reconnect-backoff.js";

export type BootstrapError = PreflightError | ResolveError;

export interface BootstrapContext {
  host: string;
  token: string;
  agentId: string;
  agentName: string;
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

  return ok({
    host: host.value,
    token: tok.value,
    agentId: resolved.value.id,
    agentName: resolved.value.name,
  });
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
  unanswered: number;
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

const DIAL_MIN_MS = 10_000;

const TURN_UPDATES = new Set([
  "user_message_chunk",
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
]);

interface LoadMeta {
  inFlight: boolean;
  undelivered: { id: string; text: string }[];
}

const NO_LOAD_META: LoadMeta = { inFlight: false, undelivered: [] };

function objectOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function loadMetaOf(result: unknown): LoadMeta {
  const platform = objectOf(objectOf(objectOf(result)?._meta)?.platform);
  const turn = platformReplayTurnMetaSchema.safeParse(platform?.turn);
  const undelivered = platformUndeliveredMetaSchema.safeParse(
    platform?.undelivered ?? [],
  );
  return {
    inFlight: turn.success && turn.data.inFlight,
    undelivered: undelivered.success
      ? undelivered.data.map((record) => ({
          id: record.id,
          text: record.blocks
            .flatMap((block) => (block.type === "text" ? [block.text] : []))
            .join("\n"),
        }))
      : [],
  };
}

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

function userTextOf(params: unknown): string | null {
  const update = (params as { update?: Record<string, unknown> } | null)
    ?.update;
  if (update?.sessionUpdate !== "user_message_chunk") return null;
  const content = update.content as { type?: unknown; text?: unknown } | null;
  return content?.type === "text" && typeof content.text === "string"
    ? content.text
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

const isTeardown = (error: JsonRpcError): boolean =>
  /^(agent (recycled|exited|restarted)|the harness exited)/.test(error.message);

/**
 * UNIT_BOUNDARY_DESCRIPTION: `dam chat`, a chat Session with an agent from
 * the person's own terminal, spoken over the agent's ACP relay as the web
 * chat speaks it. Nothing runs on the machine but the agent's own harness:
 * the person sends prompts, reads the reply as it streams and sees each tool
 * call as one line. A new chat is a regular chat Session, made on the first
 * prompt so leaving at once leaves nothing behind; `--continue` and `--resume`
 * load one and show its last steps and the prompts it never delivered. The
 * prompt shows only while no turn runs: a turn sent from here, one the load
 * reports in flight, or one another client started, whose prompt is shown
 * too, until its `platform/turnEnded`. A permission request on this Session is asked at the
 * prompt and answered by number; one answered elsewhere, in the web chat or by
 * `dam approval`, is dropped from the prompt when its tool call moves on.
 * Leaving answers none of them, so they wait for the owner as any other.
 * Ctrl+C stops a running turn and leaves only at an empty prompt.
 * A dropped connection is dialled again with backoff and a fresh token, and
 * the Session loaded again; what the agent did in between is shown once,
 * after what the screen already shows, and a prompt sent from here that the
 * agent never received is sent again.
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
      let replay: StepLog | null = null;
      let live = createStepLog();
      let running = 0;
      let remoteTurn = false;
      let leaving = false;
      let reconnecting = false;
      const permissions: PendingPermission[] = [];
      const stalls = new Set<string>();
      const sentTexts = new Map<string, string>();
      const unconfirmed = new Set<string>();
      let screen: ChatConsole | null = null;
      let finish: (end: ChatEnd) => void = () => {};
      const ended = new Promise<ChatEnd>((resolve) => {
        finish = resolve;
      });
      const busy = (): boolean => running > 0 || remoteTurn;
      const reply = createAgentTextStream();
      const writeReply = (text: string): void => {
        if (text !== "") screen?.write(agentText(text));
      };
      const flushReply = (): void => writeReply(reply.flush());

      const showPermission = (): void => {
        const head = permissions[0];
        if (!screen || !head || reconnecting) return;
        flushReply();
        for (const line of permissionLines(head.question)) screen.line(line);
        screen.prompt(permissionPrompt(head.question));
      };

      const idlePrompt = (): void => {
        if (!screen || leaving || reconnecting) return;
        flushReply();
        if (permissions.length > 0) return showPermission();
        if (!busy()) screen.prompt();
      };

      const dropAnswered = (params: unknown): void => {
        const update = objectOf(objectOf(params)?.update);
        const toolCallId = update?.toolCallId;
        const status = update?.status;
        if (typeof toolCallId !== "string" || typeof status !== "string")
          return;
        if (status === "pending") return;
        const answered = permissions.findIndex(
          (p) => p.question.toolCallId === toolCallId,
        );
        if (answered < 0) return;
        permissions.splice(answered, 1);
        screen?.line(dim("  the request was answered elsewhere"));
        if (answered === 0) idlePrompt();
      };

      const onUpdate = (params: unknown): void => {
        if (replay) {
          replay.apply(params);
          return;
        }
        if (!screen) return;
        const kind = updateKindOf(params);
        if (kind !== null && TURN_UPDATES.has(kind) && !busy())
          remoteTurn = true;
        if (kind === "tool_call_update") dropAnswered(params);
        const change = live.apply(params);
        const text = agentTextOf(params);
        if (text !== null) {
          writeReply(reply.push(text));
          return;
        }
        flushReply();
        const prompted = userTextOf(params);
        if (prompted !== null) {
          if (![...sentTexts.values()].includes(prompted))
            screen.line(userLine(prompted));
          return;
        }
        if (change?.step.kind !== "tool") return;
        const step = change.step;
        if (change.added) screen.line(toolLine(step), step.toolCallId);
        else if (isFinished(step))
          screen.replace(step.toolCallId, toolLine(step));
        else screen.redraw(step.toolCallId, toolLine(step));
      };

      const onNotification = (method: string, params: unknown): void => {
        if (sessionIdOf(params) !== sessionId || sessionId === null) return;
        if (method === "session/update") {
          onUpdate(params);
          return;
        }
        if (replay) return;
        if (method === "platform/turnEnded") {
          remoteTurn = false;
          idlePrompt();
          return;
        }
        if (method === "platform/promptAccepted") {
          const parsed = platformPromptAcceptedParamsSchema.safeParse(params);
          if (!parsed.success) return;
          if (!unconfirmed.delete(parsed.data.promptId)) return;
          if (parsed.data.queued && !parsed.data.steered)
            screen?.line(
              dim(
                remoteTurn || running > 1
                  ? "  queued behind the running turn"
                  : "  queued until the agent is ready",
              ),
            );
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
          if (permissions.some((p) => p.rpcId === request.rpcId)) return;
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

      const dialWithin = (
        token: string,
        ms: number,
      ): Promise<RunConnection | null> =>
        new Promise((resolve) => {
          let late = false;
          const timer = setTimeout(() => {
            late = true;
            resolve(null);
          }, ms);
          void dial(token).then((next) => {
            if (late) {
              next?.close();
              return;
            }
            clearTimeout(timer);
            resolve(next);
          });
        });

      const load = async (
        target: RunConnection,
        id: string,
      ): Promise<
        | { ok: true; meta: LoadMeta; history: StepLog }
        | { ok: false; error: JsonRpcError }
      > => {
        const history = createStepLog();
        replay = history;
        const loaded = await target.request("session/load", {
          sessionId: id,
          cwd: ".",
          mcpServers: [],
          _meta: { platform: { tail: true } },
        });
        replay = null;
        if (!loaded.ok) return { ok: false, error: loaded.error };
        return { ok: true, meta: loadMetaOf(loaded.result), history };
      };

      const leave = (disconnected: string | null = null): void => {
        if (leaving) return;
        leaving = true;
        const unanswered = permissions.length;
        permissions.length = 0;
        conn?.close();
        screen?.close();
        finish({
          sessionId,
          turnRunning: busy() || unanswered > 0,
          unanswered,
          disconnected,
        });
      };

      const deliver = async (
        text: string,
        retryOf: string | null = null,
      ): Promise<void> => {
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
        const promptId = randomUUID();
        sentTexts.set(promptId, text);
        unconfirmed.add(promptId);
        const outcome = await target.request("session/prompt", {
          sessionId: sid,
          prompt: [{ type: "text", text }],
          _meta: {
            platform: {
              promptId,
              surface: "cli",
              ...(retryOf !== null && { retryOf }),
            },
          },
        });
        if (conn !== target) return;
        running = Math.max(0, running - 1);
        if (
          !outcome.ok &&
          (isClosed(outcome.error) || isTeardown(outcome.error))
        )
          return;
        unconfirmed.delete(promptId);
        if (!outcome.ok)
          screen?.line(warn(`The prompt failed: ${refusalOf(outcome.error)}`));
        idlePrompt();
      };

      const showMissed = (missed: CatchUp): void => {
        if (!screen) return;
        flushReply();
        if (!missed.found)
          screen.line(
            dim("  some of the chat is not shown here; see dam session show"),
          );
        if (missed.grown !== null) writeReply(shownAgentText(missed.grown));
        for (const step of missed.finished)
          screen.line(toolLine(step), step.toolCallId);
        const mine = new Set(sentTexts.values());
        for (const step of missed.after) {
          if (step.kind === "tool")
            screen.line(toolLine(step), step.toolCallId);
          else if (step.role === "agent") writeReply(shownAgentText(step.text));
          else if (!mine.has(step.text)) screen.line(userLine(step.text));
        }
      };

      const resendLost = (meta: LoadMeta): void => {
        const lost: { text: string; retryOf: string | null }[] = [];
        for (const record of meta.undelivered) {
          const text = sentTexts.get(record.id);
          if (text === undefined) continue;
          unconfirmed.delete(record.id);
          lost.push({ text, retryOf: record.id });
        }
        for (const promptId of unconfirmed) {
          const text = sentTexts.get(promptId);
          if (text !== undefined) lost.push({ text, retryOf: null });
        }
        unconfirmed.clear();
        for (const prompt of lost) {
          screen?.line(resentLine(prompt.text));
          void deliver(prompt.text, prompt.retryOf);
        }
      };

      const reconnect = async (): Promise<void> => {
        if (leaving || reconnecting) return;
        reconnecting = true;
        running = 0;
        remoteTurn = false;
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
          if (leaving) return;
          if (!tok.ok) {
            if (tok.error.kind === "refresh-transient") continue;
            leave(`cannot refresh the sign-in: ${tok.error.kind}`);
            return;
          }
          const next = await dialWithin(
            tok.value,
            Math.max(DIAL_MIN_MS, giveUpAt - Date.now()),
          );
          if (next === null) continue;
          if (leaving) {
            next.close();
            return;
          }
          let meta: LoadMeta = NO_LOAD_META;
          let missed: CatchUp | null = null;
          if (sessionId !== null) {
            permissions.length = 0;
            const loaded = await load(next, sessionId);
            if (leaving) {
              next.close();
              return;
            }
            if (!loaded.ok) {
              next.close();
              if (isClosed(loaded.error)) continue;
              leave(
                `the chat could not be loaded again: ${loaded.error.message}`,
              );
              return;
            }
            missed = catchUp(live.steps, loaded.history.steps);
            live = loaded.history;
            meta = loaded.meta;
          } else {
            live = createStepLog();
          }
          conn = next;
          watchDrop(next);
          remoteTurn = meta.inFlight;
          reconnecting = false;
          screen?.line(dim("Reconnected"));
          if (missed !== null) showMissed(missed);
          resendLost(meta);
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

      const first = await dial(ctx.value.token);
      if (first === null)
        return err({
          kind: "agent-unreachable",
          why: (await deps.whyNotStarted?.(ctx.value)) ?? null,
        });
      if (sessionId !== null) {
        const loaded = await load(first, sessionId);
        if (!loaded.ok) {
          first.close();
          return err({
            kind: "session-failed",
            reason: `session '${sessionId}' could not be loaded: ${loaded.error.message}`,
          });
        }
        conn = first;
        live = loaded.history;
        remoteTurn = loaded.meta.inFlight;
        screen = deps.openConsole();
        for (const line of headerLines(input.agentRef, sessionId))
          screen.line(line);
        for (const line of historyLines(loaded.history.steps))
          screen.line(line);
        for (const record of loaded.meta.undelivered)
          screen.line(undeliveredLine(record.text));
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
        void deliver(line);
      });
      screen.onInterrupt((typing) => {
        if (permissions.length > 0 || busy()) {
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
