import {
  createTRPCClient,
  httpBatchLink,
  httpLink,
  splitLink,
  type TRPCClient,
} from "@trpc/client";
import {
  AGENT_UNREACHABLE,
  type AgentUnreachableBody,
  type AppRouter,
} from "api-server-api";
import type { AppRouter as AgentRuntimeAppRouter } from "agent-runtime-api";
import type { TokenProvider } from "../../auth/index.js";
import { movedServerReason } from "../moved-server.js";

export type TrpcClient = TRPCClient<AppRouter>;
export type AgentTrpcClient = TRPCClient<AgentRuntimeAppRouter>;

export class AuthRequiredAtTransportError extends Error {
  readonly kind = "auth-required" as const;
  constructor(reason: string) {
    super(reason);
    this.name = "AuthRequiredAtTransportError";
  }
}

export class HostMovedAtTransportError extends Error {
  readonly kind = "moved-server" as const;
  constructor(reason: string) {
    super(reason);
    this.name = "HostMovedAtTransportError";
  }
}

export class RedirectRefusedAtTransportError extends Error {
  readonly kind = "redirect-refused" as const;
  constructor(public readonly status: number) {
    super(`redirect refused (HTTP ${String(status)})`);
    this.name = "RedirectRefusedAtTransportError";
  }
}

export class TermsStaleAtTransportError extends Error {
  readonly kind = "terms-stale" as const;
  constructor(public readonly host: string) {
    super(`Terms of Use acceptance required at ${host}`);
    this.name = "TermsStaleAtTransportError";
  }
}

export class ForbiddenAtTransportError extends Error {
  readonly kind = "forbidden" as const;
  constructor(public readonly detail: string) {
    super(detail || "access denied");
    this.name = "ForbiddenAtTransportError";
  }
}

export class AgentUnavailableAtTransportError extends Error {
  readonly kind = "agent-unavailable" as const;
  constructor(public readonly reason?: string) {
    super(
      reason === undefined
        ? "the agent is unreachable"
        : `the agent is unavailable: ${reason}`,
    );
    this.name = "AgentUnavailableAtTransportError";
  }
}

export class NonJsonAnswerAtTransportError extends Error {
  readonly kind = "non-json-answer" as const;
  constructor(
    public readonly status: number,
    statusText: string,
  ) {
    super(
      `the server answered HTTP ${String(status)}${statusText ? ` ${statusText}` : ""} with a body that is not an API response`,
    );
    this.name = "NonJsonAnswerAtTransportError";
  }
}

function buildAuthHeaders(deps: {
  host: string;
  tokenProvider: TokenProvider;
}): () => Promise<Record<string, string>> {
  return async () => {
    const result = await deps.tokenProvider.getValidAccessToken(deps.host);
    if (result.ok) return { authorization: `Bearer ${result.value}` };
    const e = result.error as {
      kind: string;
      reason?: string;
      host?: string;
    };
    if (e.kind === "not-logged-in" || e.kind === "session-expired") {
      const reason =
        e.kind === "not-logged-in"
          ? e.host
            ? `not logged in to ${e.host}`
            : "not logged in"
          : e.host
            ? `session expired for ${e.host}`
            : "session expired";
      throw new AuthRequiredAtTransportError(reason);
    }
    throw new Error(e.reason ?? e.kind);
  };
}

function wrapFetchWithServerGates(
  host: string,
  baseFetch?: typeof fetch,
): typeof fetch {
  const inner = baseFetch ?? fetch;
  return (async (input, init) => {
    const response = await inner(input, { ...init, redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const moved = movedServerReason(host, response.headers.get("location"));
      throw moved === null
        ? new RedirectRefusedAtTransportError(response.status)
        : new HostMovedAtTransportError(moved);
    }
    if (response.status === 502) {
      const body = (await response
        .clone()
        .json()
        .catch(() => ({}))) as Partial<AgentUnreachableBody>;
      if (body.error === AGENT_UNREACHABLE)
        throw new AgentUnavailableAtTransportError(
          typeof body.message === "string" ? body.message : undefined,
        );
    }
    if (
      !response.ok &&
      !(response.headers.get("content-type") ?? "").includes("json")
    )
      throw new NonJsonAnswerAtTransportError(
        response.status,
        response.statusText,
      );
    if ([401, 403, 412].includes(response.status)) {
      const clone = response.clone();
      let body: { error?: string; message?: string };
      try {
        body = (await clone.json()) as { error?: string; message?: string };
      } catch {
        return response;
      }
      if (body.error === "terms_stale")
        throw new TermsStaleAtTransportError(host);
      if (body.error === "unauthorized")
        throw new AuthRequiredAtTransportError(`session expired for ${host}`);
      if (body.error === "forbidden")
        throw new ForbiddenAtTransportError(
          typeof body.message === "string" ? body.message : "",
        );
    }
    return response;
  }) as typeof fetch;
}

/* UNIT_BOUNDARY_DESCRIPTION: a plain request to the server with the caller's sign-in, held to the same gates as a tRPC call: a redirect, a stale sign-in, terms not accepted, an agent that cannot start or an answer that is no API answer is thrown as the same error. */
export function createServerFetch(deps: {
  host: string;
  tokenProvider: TokenProvider;
}): (path: string, init?: RequestInit) => Promise<Response> {
  const gated = wrapFetchWithServerGates(deps.host);
  const authHeaders = buildAuthHeaders(deps);
  return async (path, init) => {
    const headers = new Headers(init?.headers);
    for (const [name, value] of Object.entries(await authHeaders()))
      headers.set(name, value);
    return gated(`${deps.host.replace(/\/+$/, "")}${path}`, {
      ...init,
      headers,
    });
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Calls that hold their request open on the server.
 * A batch answers only when every call in it has, so a long poll sharing one
 * with anything else holds that call for the whole poll: a satellite worker's
 * claim issued beside a still-open claim waited out its 25 seconds before
 * taking work it was free to run.
 */
const LONG_POLLS = new Set(["satellites.claimFenced"]);

export function createTrpcClient(deps: {
  host: string;
  tokenProvider: TokenProvider;
  fetch?: typeof fetch;
}): TrpcClient {
  const options = {
    url: `${deps.host.replace(/\/+$/, "")}/api/trpc`,
    fetch: wrapFetchWithServerGates(deps.host, deps.fetch),
    headers: buildAuthHeaders(deps),
  };
  return createTRPCClient<AppRouter>({
    links: [
      splitLink({
        condition: (op) => LONG_POLLS.has(op.path),
        true: httpLink(options),
        false: httpBatchLink(options),
      }),
    ],
  });
}

export function createAgentTrpcClient(deps: {
  host: string;
  agentId: string;
  tokenProvider: TokenProvider;
  fetch?: typeof fetch;
}): AgentTrpcClient {
  const base = `${deps.host.replace(/\/+$/, "")}/api/agents/${encodeURIComponent(deps.agentId)}/trpc`;
  return createTRPCClient<AgentRuntimeAppRouter>({
    links: [
      httpBatchLink({
        url: base,
        fetch: wrapFetchWithServerGates(deps.host, deps.fetch),
        headers: buildAuthHeaders(deps),
      }),
    ],
  });
}
