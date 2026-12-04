import type { Context } from "hono";
import { AGENT_UNREACHABLE, type AgentUnreachableBody } from "api-server-api";
import { getLogger } from "../../../core/logger.js";
import { formatError } from "../../../core/format-error.js";
import {
  hasErrorCode,
  retryWhileUnreachable,
} from "../../../core/retry-unreachable.js";
import { securityLog } from "../../../core/security-log.js";
import {
  describeWakeFailure,
  isAgentStoppedError,
  isAgentWakeTimeoutError,
} from "../../../modules/agents/index.js";
import { agentServiceAddress } from "../../../modules/agents/infrastructure/k8s.js";
import { clientIp, hasAgentBinding } from "../admission/auth.js";
import { holdsScope } from "api-server-api";
import type { ApiVariables } from "../deps.js";
import type { EditorRuntimeAccess } from "./editor-runtime-access.js";

export interface AgentTrpcProxyDeps {
  namespace: string;
  verifyOwner: (agentId: string, ownerSub: string) => Promise<boolean>;
  editorRuntime: EditorRuntimeAccess;
  ensureReady: (agentId: string) => Promise<unknown>;
  upstreamBase?: (agentId: string) => string;
}

const CONNECT_RETRY_BUDGET_MS = 2_000;
const CONNECT_RETRY_FIRST_DELAY_MS = 100;
const CONNECT_RETRY_MAX_DELAY_MS = 800;
const REPLAYABLE_BODY_MAX_BYTES = 1024 * 1024;
const NEVER_REACHED_CODES = new Set([
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
]);
const MAYBE_REACHED_CODES = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"]);
const REQUEST_HEADER_ALLOWLIST = new Set([
  "accept",
  "content-type",
  "trpc-accept",
]);
const RESPONSE_HEADER_ALLOWLIST = new Set(["content-type"]);

function retryableFor(method: string, replayable: boolean) {
  if (method === "GET" || method === "HEAD")
    return (err: unknown) =>
      hasErrorCode(err, NEVER_REACHED_CODES) ||
      hasErrorCode(err, MAYBE_REACHED_CODES);
  if (replayable)
    return (err: unknown) => hasErrorCode(err, NEVER_REACHED_CODES);
  return () => false;
}

async function replayableBody(req: Request): Promise<BodyInit | null> {
  if (req.method === "GET" || req.method === "HEAD") return null;
  const length = Number(req.headers.get("content-length") ?? NaN);
  return length <= REPLAYABLE_BODY_MAX_BYTES
    ? new Uint8Array(await req.arrayBuffer())
    : req.body;
}

type ProxyCtx = Context<{ Variables: ApiVariables }>;

export function createAgentTrpcProxy(deps: AgentTrpcProxyDeps) {
  const upstreamBase =
    deps.upstreamBase ??
    ((agentId: string) =>
      `http://${agentServiceAddress(agentId, deps.namespace)}`);
  return async (c: ProxyCtx) => {
    const user = c.get("user");
    const agentId = c.req.param("id")!;
    const rest = c.req.path.replace(`/api/agents/${agentId}/trpc`, "");
    const admitted =
      (await deps.verifyOwner(agentId, user.sub)) ||
      (await deps.editorRuntime(agentId, user, {
        paths: rest.replace(/^\//, "").split(",").filter(Boolean),
        mutation: c.req.method !== "GET",
      }));
    if (!admitted) {
      securityLog("warn", "authz.owner_mismatch", {
        category: "authz",
        actor: user.sub,
        actorKind: "user",
        agentId,
        decision: "deny",
        reason: "not-owner",
        sourceIp: clientIp(c),
        detail: { surface: "trpc-proxy" },
      });
      return c.json({ error: "not found" }, 404);
    }
    if (!holdsScope(user, "sessions:manage")) {
      return c.json(
        { error: "forbidden", message: "Requires sessions:manage" },
        403,
      );
    }
    if (!hasAgentBinding(user, agentId)) {
      return c.json(
        {
          error: "forbidden",
          message: `API key is not bound to agent ${agentId}`,
        },
        403,
      );
    }

    try {
      await deps.ensureReady(agentId);
    } catch (err) {
      getLogger().warn(
        { agentId, error: (err as Error).message },
        "trpc-proxy.ensure-ready.failed",
      );
      const body: AgentUnreachableBody = {
        error: AGENT_UNREACHABLE,
        ...(isAgentWakeTimeoutError(err)
          ? {
              reason: err.failure.kind,
              message: describeWakeFailure(err.failure),
            }
          : {}),
        ...(isAgentStoppedError(err)
          ? { reason: "stopped", message: "the agent is stopped" }
          : {}),
      };
      return c.json(body, 502);
    }

    const qs = c.req.url.includes("?") ? "?" + c.req.url.split("?")[1] : "";
    const upstreamUrl = `${upstreamBase(agentId)}/api/trpc${rest}${qs}`;
    const headers = new Headers();
    for (const [name, value] of c.req.raw.headers) {
      if (REQUEST_HEADER_ALLOWLIST.has(name.toLowerCase()))
        headers.set(name, value);
    }
    try {
      const body = await replayableBody(c.req.raw);
      const replayable = !(body instanceof ReadableStream);
      const upstream = await retryWhileUnreachable(
        "trpc-proxy",
        () =>
          fetch(upstreamUrl, {
            method: c.req.method,
            headers,
            body,
            redirect: "error",
            // @ts-expect-error -- node fetch supports duplex
            duplex: "half",
          }),
        {
          budgetMs: CONNECT_RETRY_BUDGET_MS,
          delayMs: CONNECT_RETRY_FIRST_DELAY_MS,
          maxDelayMs: CONNECT_RETRY_MAX_DELAY_MS,
          retryable: retryableFor(c.req.method, replayable),
          log: (msg) => getLogger().info({ agentId }, msg),
        },
      );
      const outHeaders = new Headers();
      for (const [name, value] of upstream.headers) {
        if (RESPONSE_HEADER_ALLOWLIST.has(name.toLowerCase()))
          outHeaders.set(name, value);
      }
      return new Response(upstream.body, {
        status: upstream.status,
        headers: outHeaders,
      });
    } catch (err) {
      getLogger().warn(
        {
          agentId,
          method: c.req.method,
          error: formatError(err),
          cause:
            err instanceof Error && err.cause
              ? formatError(err.cause)
              : undefined,
        },
        "trpc-proxy.upstream.failed",
      );
      return c.json({ error: "agent unreachable" }, 502);
    }
  };
}
