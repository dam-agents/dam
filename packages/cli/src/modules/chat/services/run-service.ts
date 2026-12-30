import { randomUUID } from "node:crypto";
import {
  AUTH_ERROR_HINT,
  acpNativeRowId,
  platformPromptAcceptedParamsSchema,
  platformPromptStartedParamsSchema,
  platformRunEndedParamsSchema,
  platformRunResultResponseSchema,
  platformTurnEndedParamsSchema,
  PROMPT_QUEUE_FULL_CODE,
  runEndedSupported,
  SessionMode,
  SessionType,
  type PlatformRunResult,
} from "api-server-api";
import {
  NO_MODEL_REASON,
  PROVIDER_LISTING_FAILED_REASON,
} from "agent-runtime-api";

import { err, ok, type Result } from "../../../result.js";
import {
  connectRun,
  initializeAcp,
  type RpcOutcome,
  type RunConnection,
} from "../infrastructure/acp-run-connection.js";
import { acpUrl } from "../infrastructure/acp-session-client.js";
import { RECONNECT_BACKOFF_MS } from "../domain/reconnect-backoff.js";
import type { BootstrapContext, BootstrapError } from "./chat-service.js";
import { printable } from "../../shared/printable.js";

export const DEFAULT_RUN_TIMEOUT_SECONDS = 3600;

/**
 * UNIT_BOUNDARY_DESCRIPTION: the runtime refuses for lack of a model only
 * when no provider the agent holds serves the session, so the CLI adds the
 * command that grants one from here. A provider that rejected its key already
 * carries the hint that names where to replace it, so only that refusal earns
 * a command; a provider the CLI cannot reach is left to its own advice, since
 * nothing here can tell whether the key is at fault.
 */
export function noModelHint(error: {
  message?: unknown;
  data?: unknown;
}): string {
  const reason = (error.data as { platform?: { reason?: unknown } } | undefined)
    ?.platform?.reason;
  if (reason === NO_MODEL_REASON)
    return "\nhint: grant a model provider from `dam connection list` with `dam agent update <agent> --provider <connection>`";
  const rejectedKey =
    reason === PROVIDER_LISTING_FAILED_REASON &&
    typeof error.message === "string" &&
    error.message.startsWith(AUTH_ERROR_HINT);
  return rejectedKey
    ? "\nhint: check the provider's key with `dam connection test <connection>` (`dam connection list --providers` names it)"
    : "";
}

export type RunError =
  | BootstrapError
  | { kind: "run-failed"; reason: string; sessionId?: string }
  | { kind: "agent-unreachable"; why: string | null; sessionId?: string };

type TurnOutcome =
  | {
      kind: "completed";
      sessionId: string;
      stopReason: string | null;
      text: string;
    }
  | { kind: "async-started"; sessionId: string }
  | { kind: "timed-out"; sessionId: string };

export type RunOutcome = TurnOutcome & { agent: { id: string; name: string } };

export type GetOutcome =
  | { kind: "done"; result: PlatformRunResult }
  | { kind: "pending"; sessionId: string }
  | { kind: "none"; sessionId: string }
  | { kind: "timed-out"; sessionId: string };

export type CancelOutcome =
  | { kind: "cancelled"; sessionId: string }
  | { kind: "not-running"; sessionId: string };

export interface SessionChoices {
  harness?: string;
  model?: string;
  settings?: Record<string, string>;
}

export interface RunService {
  run(input: {
    agentRef: string;
    serverFlag?: string;
    prompt: string;
    sessionId?: string;
    choices?: SessionChoices;
    async?: boolean;
    quiet?: boolean;
    timeoutSeconds: number;
  }): Promise<Result<RunOutcome, RunError>>;
  get(input: {
    agentRef: string;
    serverFlag?: string;
    sessionId: string;
    wait?: boolean;
    timeoutSeconds: number;
  }): Promise<Result<GetOutcome, RunError>>;
  cancel(input: {
    agentRef: string;
    serverFlag?: string;
    sessionId: string;
  }): Promise<Result<CancelOutcome, RunError>>;
}

type RunInput = Parameters<RunService["run"]>[0];

export interface RunServiceDeps {
  bootstrap: (
    agentRef: string,
    serverFlag?: string,
  ) => Promise<Result<BootstrapContext, BootstrapError>>;
  out: (text: string) => void;
  errOut: (line: string) => void;
  onInterrupt?: (handler: () => void) => () => void;
  reconnectBackoffMs?: readonly number[];
  whyNotStarted?: (ctx: BootstrapContext) => Promise<string | null>;
}

type RunEvent =
  | { kind: "prompt-started" }
  | { kind: "prompt-queued" }
  | { kind: "turn-ended"; promptId: string | null; stopReason: string | null }
  | { kind: "run-ended"; promptId: string | null; stopReason: string | null }
  | { kind: "prompt-response"; outcome: RpcOutcome };

interface RunLink {
  conn: RunConnection;
  runEnded: boolean;
}

interface Waiter {
  push(event: RunEvent): void;
  next(
    deadlineAt: number,
    closed: Promise<void>,
  ): Promise<RunEvent | "closed" | "timed-out">;
}

function createWaiter(): Waiter {
  const buffered: RunEvent[] = [];
  let wake: (() => void) | null = null;
  return {
    push(event) {
      buffered.push(event);
      wake?.();
    },
    async next(deadlineAt, closed) {
      for (;;) {
        const head = buffered.shift();
        if (head !== undefined) return head;
        const remaining = deadlineAt - Date.now();
        if (remaining <= 0) return "timed-out";
        let timer: ReturnType<typeof setTimeout>;
        let onClosed = false;
        await Promise.race([
          new Promise<void>((resolve) => {
            wake = resolve;
            timer = setTimeout(resolve, remaining);
          }),
          closed.then(() => {
            onClosed = true;
          }),
        ]);
        wake = null;
        clearTimeout(timer!);
        if (buffered.length > 0) continue;
        if (onClosed) return "closed";
        if (Date.now() >= deadlineAt) return "timed-out";
      }
    },
  };
}

function extractText(params: unknown): string | null {
  if (typeof params !== "object" || params === null) return null;
  const update = (params as { update?: unknown }).update;
  if (typeof update !== "object" || update === null) return null;
  const u = update as Record<string, unknown>;
  if (u.sessionUpdate !== "agent_message_chunk") return null;
  const content = u.content;
  if (typeof content !== "object" || content === null) return null;
  const c = content as Record<string, unknown>;
  return c.type === "text" && typeof c.text === "string" ? c.text : null;
}

function sessionIdOf(params: unknown): string | null {
  if (typeof params !== "object" || params === null) return null;
  const sid = (params as { sessionId?: unknown }).sessionId;
  return typeof sid === "string" ? sid : null;
}

export function stallLine(
  agentId: string,
  request: { rpcId: number | string; params: unknown },
): string {
  const params = (request.params ?? {}) as {
    sessionId?: unknown;
    toolCall?: { title?: unknown; rawInput?: { approvalId?: unknown } };
  };
  const shown =
    typeof params.toolCall?.title === "string"
      ? params.toolCall.title
      : "tool call";
  const egressId = params.toolCall?.rawInput?.approvalId;
  const approvalId =
    typeof egressId === "string"
      ? egressId
      : typeof params.sessionId === "string"
        ? acpNativeRowId(agentId, params.sessionId, request.rpcId)
        : null;
  const title = printable(shown);
  return approvalId === null
    ? `run stalled on a permission request (${title}) — see: dam approval list`
    : `run stalled on a permission request (${title}) — resolve with: dam approval approve ${approvalId}`;
}

function matchesPrompt(result: PlatformRunResult, promptId: string): boolean {
  return result.promptId === promptId || result.promptId === null;
}

function stopReasonOf(result: unknown): string | null {
  const stopReason = (result as { stopReason?: unknown } | null)?.stopReason;
  return typeof stopReason === "string" ? stopReason : null;
}

function resultSessionId(result: unknown): string | null {
  if (typeof result !== "object" || result === null) return null;
  const sid = (result as { sessionId?: unknown }).sessionId;
  return typeof sid === "string" && sid.length > 0 ? sid : null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Drives a headless run over an agent's ACP relay:
 * open a Session tagged `cli_run`, submit one prompt, stream the assistant's
 * text, and map the run's stopReason to the outcome. The run ends at
 * `platform/runEnded`, which the runtime sends once the harness is idle, not
 * at the prompt response: Claude Code answers the prompt and then works on in
 * a follow-up turn of its own when its background agents report. A runtime
 * that does not announce the `runEnded` capability in its initialize answer
 * sends no such signal, and the run ends at the prompt response. It never
 * answers permission requests — those are mirrored into the approvals queue,
 * and it prints where to act on them — and it survives a dropped socket: the
 * turn keeps running agent-side, so it reconnects with backoff, re-loads the
 * Session, and finishes from the agent's run-result record, printing only the
 * text it has not printed yet. `get` reads that record after the fact and can
 * wait for the turn to end; `cancel` sends `session/cancel` into a running
 * turn. One deliberate simplification: after a reconnect it stops streaming
 * and prints the remainder only at turn end — chunk-exact resume would need
 * frame identity the transcript replay does not carry.
 */
export function createRunService(deps: RunServiceDeps): RunService {
  async function connect(
    ctx: BootstrapContext,
    waiter: Waiter,
    sessionFilter: () => string | null,
    onText: (text: string) => void,
    onPromptStarted?: () => void,
  ): Promise<RunLink | null> {
    let conn: RunConnection;
    const stalls = new Set<string>();
    try {
      conn = await connectRun({
        url: acpUrl(ctx.host, ctx.agentId, ctx.token),
        onPermissionRequest: (request) => {
          const line = stallLine(ctx.agentId, request);
          if (stalls.has(line)) return;
          stalls.add(line);
          deps.errOut(line);
        },
        onNotification: (method, params) => {
          const sid = sessionIdOf(params);
          if (sid === null || sid !== sessionFilter()) return;
          if (method === "session/update") {
            const text = extractText(params);
            if (text !== null) onText(text);
            return;
          }
          if (method === "platform/promptStarted") {
            const parsed = platformPromptStartedParamsSchema.safeParse(params);
            if (parsed.success) {
              onPromptStarted?.();
              waiter.push({ kind: "prompt-started" });
            }
            return;
          }
          if (method === "platform/promptAccepted") {
            const parsed = platformPromptAcceptedParamsSchema.safeParse(params);
            if (parsed.success && parsed.data.queued)
              waiter.push({ kind: "prompt-queued" });
            return;
          }
          if (method === "platform/runEnded") {
            const parsed = platformRunEndedParamsSchema.safeParse(params);
            waiter.push({
              kind: "run-ended",
              promptId: parsed.success ? (parsed.data.promptId ?? null) : null,
              stopReason: parsed.success
                ? (parsed.data.stopReason ?? null)
                : null,
            });
            return;
          }
          if (method === "platform/turnEnded") {
            const parsed = platformTurnEndedParamsSchema.safeParse(params);
            waiter.push({
              kind: "turn-ended",
              promptId: parsed.success ? (parsed.data.promptId ?? null) : null,
              stopReason: parsed.success
                ? (parsed.data.stopReason ?? null)
                : null,
            });
          }
        },
      });
    } catch {
      return null;
    }
    const init = await initializeAcp(conn, "platform-cli-run");
    if (!init.ok) {
      conn.close();
      return null;
    }
    return { conn, runEnded: runEndedSupported(init.result) };
  }

  async function unreachable(ctx: BootstrapContext, sessionId?: string) {
    return err({
      kind: "agent-unreachable" as const,
      why: (await deps.whyNotStarted?.(ctx)) ?? null,
      ...(sessionId === undefined ? {} : { sessionId }),
    });
  }

  async function loadSession(
    conn: RunConnection,
    sessionId: string,
  ): Promise<
    Result<unknown, { kind: "run-failed"; reason: string; sessionId: string }>
  > {
    const loaded = await conn.request("session/load", {
      sessionId,
      cwd: ".",
      mcpServers: [],
      _meta: { platform: { tail: true } },
    });
    if (!loaded.ok) {
      return err({
        kind: "run-failed" as const,
        reason: `session '${sessionId}' could not be loaded: ${loaded.error.message}`,
        sessionId,
      });
    }
    return ok(loaded.result);
  }

  async function fetchRunResult(
    conn: RunConnection,
    sessionId: string,
  ): Promise<
    | { status: "done"; result: PlatformRunResult }
    | { status: "pending" }
    | { status: "interrupted" }
    | { status: "none" }
    | null
  > {
    const res = await conn.request("platform/runResult", { sessionId });
    if (!res.ok) return null;
    const parsed = platformRunResultResponseSchema.safeParse(res.result);
    return parsed.success ? parsed.data : null;
  }

  function interruptedRun(sessionId: string) {
    return err({
      kind: "run-failed" as const,
      reason:
        "the run was interrupted and will not finish — the agent went down mid-run; run it again",
      sessionId,
    });
  }

  async function reconnectAndFinish(opts: {
    ctx: BootstrapContext;
    sessionId: string;
    promptId: string;
    deadlineAt: number;
    received: string;
    out: (text: string) => void;
  }): Promise<Result<TurnOutcome, RunError>> {
    const { ctx, sessionId, promptId, deadlineAt } = opts;
    let backoffStep = 0;

    const finish = (
      result: PlatformRunResult,
    ): Result<TurnOutcome, RunError> => {
      const remainder = result.finalText.slice(opts.received.length);
      if (remainder.length > 0) opts.out(remainder);
      if (result.truncated)
        deps.errOut("note: the recorded run output was truncated");
      return ok({
        kind: "completed" as const,
        sessionId,
        stopReason: result.stopReason,
        text: result.finalText,
      });
    };

    for (;;) {
      if (Date.now() >= deadlineAt)
        return ok({ kind: "timed-out" as const, sessionId });
      const backoff = deps.reconnectBackoffMs ?? RECONNECT_BACKOFF_MS;
      const delay = backoff[
        Math.min(backoffStep, backoff.length - 1)
      ] as number;
      backoffStep += 1;
      await new Promise((resolve) => setTimeout(resolve, delay));

      const waiter = createWaiter();
      const link = await connect(
        ctx,
        waiter,
        () => sessionId,
        () => {},
      );
      if (link === null) continue;
      const { conn } = link;
      deps.errOut("reconnected; waiting for the turn to finish");

      try {
        const loaded = await loadSession(conn, sessionId);
        if (!loaded.ok) return loaded;

        for (;;) {
          const record = await fetchRunResult(conn, sessionId);
          if (
            record?.status === "done" &&
            matchesPrompt(record.result, promptId)
          )
            return finish(record.result);
          if (record?.status === "interrupted")
            return interruptedRun(sessionId);

          const event = await waiter.next(deadlineAt, conn.closed);
          if (event === "timed-out")
            return ok({ kind: "timed-out" as const, sessionId });
          if (event === "closed") break;
          if (event.kind !== "turn-ended" && event.kind !== "run-ended")
            continue;
          if (event.promptId !== null && event.promptId !== promptId) continue;
          const after = await fetchRunResult(conn, sessionId);
          if (after?.status === "done" && matchesPrompt(after.result, promptId))
            return finish(after.result);
          const ended = event.kind === "run-ended" || !link.runEnded;
          if (ended && event.promptId === promptId) {
            deps.errOut(
              "note: the turn ended but no run record was found; output may be incomplete",
            );
            return ok({
              kind: "completed" as const,
              sessionId,
              stopReason: event.stopReason,
              text: opts.received,
            });
          }
        }
      } finally {
        conn.close();
      }
    }
  }

  async function runTurn(
    ctx: BootstrapContext,
    input: RunInput,
  ): Promise<Result<TurnOutcome, RunError>> {
    const deadlineAt = Date.now() + input.timeoutSeconds * 1000;
    const promptId = randomUUID();
    let sessionId: string | null = input.sessionId ?? null;
    const streaming = input.async !== true;
    let started = input.sessionId === undefined;
    let received = "";
    const out = (text: string): void => {
      if (input.quiet !== true) deps.out(text);
    };

    const waiter = createWaiter();
    const link = await connect(
      ctx,
      waiter,
      () => sessionId,
      (text) => {
        if (!started || !streaming) return;
        out(text);
        received += text;
      },
      () => {
        started = true;
      },
    );
    if (link === null) return unreachable(ctx);
    const { conn } = link;
    let answered = false;

    let releaseInterrupt = (): void => {};
    try {
      if (sessionId === null) {
        const created = await conn.request("session/new", {
          cwd: ".",
          mcpServers: [],
          _meta: {
            platform: {
              mode: SessionMode.Chat,
              type: SessionType.CliRun,
              ...(input.choices && { ...input.choices, follows: null }),
            },
          },
        });
        if (!created.ok)
          return err({
            kind: "run-failed" as const,
            reason: `session could not be created: ${created.error.message}${noModelHint(created.error)}`,
          });
        sessionId = resultSessionId(created.result);
        if (sessionId === null)
          return err({
            kind: "run-failed" as const,
            reason: "the agent returned no session id",
          });
      } else {
        const loaded = await loadSession(conn, sessionId);
        if (!loaded.ok) return loaded;
      }
      const sid = sessionId;

      releaseInterrupt =
        deps.onInterrupt?.(() => {
          deps.errOut("cancelling the run");
          conn.notify("session/cancel", { sessionId: sid });
        }) ?? ((): void => {});

      void conn
        .request("session/prompt", {
          sessionId: sid,
          prompt: [{ type: "text", text: input.prompt }],
          _meta: { platform: { promptId, surface: "cli" } },
        })
        .then((outcome) => {
          waiter.push({ kind: "prompt-response", outcome });
        });

      for (;;) {
        const event = await waiter.next(deadlineAt, conn.closed);
        if (event === "timed-out")
          return ok({ kind: "timed-out" as const, sessionId: sid });
        if (event === "closed") {
          deps.errOut(
            answered
              ? `connection lost while the agent works on; the run continues on the agent (session ${sid})`
              : `connection lost mid-turn; the run continues on the agent (session ${sid})`,
          );
          return reconnectAndFinish({
            ctx: ctx,
            sessionId: sid,
            promptId,
            deadlineAt,
            received,
            out,
          });
        }

        if (
          event.kind === "run-ended" &&
          (event.promptId === null || event.promptId === promptId)
        )
          return ok({
            kind: "completed" as const,
            sessionId: sid,
            stopReason: event.stopReason,
            text: received,
          });

        if (event.kind === "prompt-response") {
          const outcome = event.outcome;
          if (outcome.ok) {
            answered = true;
            if (link.runEnded) continue;
            return ok({
              kind: "completed" as const,
              sessionId: sid,
              stopReason: stopReasonOf(outcome.result),
              text: received,
            });
          }
          if (outcome.error.message === "connection closed") {
            deps.errOut(
              `connection lost mid-turn; the run continues on the agent (session ${sid})`,
            );
            return reconnectAndFinish({
              ctx: ctx,
              sessionId: sid,
              promptId,
              deadlineAt,
              received,
              out,
            });
          }
          const queueFull =
            typeof outcome.error.data === "object" &&
            outcome.error.data !== null &&
            (outcome.error.data as { code?: unknown }).code ===
              PROMPT_QUEUE_FULL_CODE;
          return err({
            kind: "run-failed" as const,
            reason: queueFull
              ? "the session's prompt queue is full — try again later"
              : `prompt failed: ${outcome.error.message}${noModelHint(outcome.error)}`,
            sessionId: sid,
          });
        }

        if (event.kind === "prompt-queued" && !started)
          deps.errOut("prompt queued behind a running turn; waiting");
        if (event.kind === "prompt-started") {
          started = true;
          if (input.async)
            return ok({ kind: "async-started" as const, sessionId: sid });
        }
      }
    } finally {
      releaseInterrupt();
      conn.close();
    }
  }

  return {
    async run(input) {
      const ctx = await deps.bootstrap(input.agentRef, input.serverFlag);
      if (!ctx.ok) return ctx;
      const turn = await runTurn(ctx.value, input);
      if (!turn.ok) return turn;
      const agent = { id: ctx.value.agentId, name: ctx.value.agentName };
      return ok({ ...turn.value, agent });
    },

    async get(input) {
      const ctx = await deps.bootstrap(input.agentRef, input.serverFlag);
      if (!ctx.ok) return ctx;
      const deadlineAt = Date.now() + input.timeoutSeconds * 1000;
      const sessionId = input.sessionId;
      let firstAttempt = true;

      for (;;) {
        if (!firstAttempt) {
          if (Date.now() >= deadlineAt)
            return ok({ kind: "timed-out" as const, sessionId });
          await new Promise((resolve) => setTimeout(resolve, 2_000));
        }
        firstAttempt = false;

        const waiter = createWaiter();
        const link = await connect(
          ctx.value,
          waiter,
          () => sessionId,
          () => {},
        );
        if (link === null) {
          if (input.wait) continue;
          return unreachable(ctx.value, sessionId);
        }
        const { conn } = link;

        try {
          const record = await fetchRunResult(conn, sessionId);
          if (record === null)
            return err({
              kind: "run-failed" as const,
              reason:
                "the agent does not support run results — update its image",
              sessionId,
            });
          if (record.status === "done")
            return ok({ kind: "done" as const, result: record.result });
          if (record.status === "interrupted") return interruptedRun(sessionId);
          if (record.status === "none" && !input.wait)
            return ok({ kind: "none" as const, sessionId });
          if (!input.wait) return ok({ kind: "pending" as const, sessionId });

          const loaded = await loadSession(conn, sessionId);
          if (!loaded.ok) return loaded;

          for (;;) {
            const event = await waiter.next(deadlineAt, conn.closed);
            if (event === "timed-out")
              return ok({ kind: "timed-out" as const, sessionId });
            if (event === "closed") break;
            if (event.kind !== "turn-ended" && event.kind !== "run-ended")
              continue;
            const after = await fetchRunResult(conn, sessionId);
            if (after?.status === "done")
              return ok({ kind: "done" as const, result: after.result });
          }
        } finally {
          conn.close();
        }
      }
    },

    async cancel(input) {
      const ctx = await deps.bootstrap(input.agentRef, input.serverFlag);
      if (!ctx.ok) return ctx;
      const sessionId = input.sessionId;
      const link = await connect(
        ctx.value,
        createWaiter(),
        () => sessionId,
        () => {},
      );
      if (link === null) return unreachable(ctx.value, sessionId);
      const { conn } = link;
      try {
        const record = await fetchRunResult(conn, sessionId);
        if (record === null)
          return err({
            kind: "run-failed" as const,
            reason:
              "could not read the run state — the agent may not support run results; update its image, or cancel from the UI",
            sessionId,
          });
        if (record.status !== "pending")
          return ok({ kind: "not-running" as const, sessionId });
        conn.notify("session/cancel", { sessionId });
        return ok({ kind: "cancelled" as const, sessionId });
      } finally {
        conn.close();
      }
    },
  };
}
