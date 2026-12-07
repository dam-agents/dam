import { describe, it, expect, vi } from "vitest";
import { AGENT_UNREACHABLE } from "api-server-api";
import {
  AuthRequiredAtTransportError,
  createAgentTrpcClient,
  createTrpcClient,
} from "../modules/shared/trpc/trpc-client.js";
import { ok, err } from "../result.js";
import type { TokenProvider } from "../modules/auth/index.js";

const HOST = "http://api-server.localhost:4444";

function mockFetch(captured: Request[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input as RequestInfo, init);
    captured.push(req);
    const body = JSON.stringify([{ result: { data: [] } }]);
    return new Response(body, {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

function fakeTokenProvider(
  fn: () => ReturnType<TokenProvider["getValidAccessToken"]>,
): TokenProvider {
  return { getValidAccessToken: vi.fn(fn) };
}

describe("shared trpc-client adapter", () => {
  it("attaches the bearer header from tokenProvider on each request", async () => {
    const captured: Request[] = [];
    const fetchSpy = vi.fn(mockFetch(captured));
    const tp = fakeTokenProvider(async () => ok("AT-1"));
    const trpc = createTrpcClient({
      host: HOST,
      tokenProvider: tp,
      fetch: fetchSpy,
    });

    await trpc.agents.list.query();

    expect(tp.getValidAccessToken).toHaveBeenCalledOnce();
    expect(captured).toHaveLength(1);
    expect(captured[0]!.headers.get("authorization")).toBe("Bearer AT-1");
  });

  /**
   * TEST_SCENARIO: A satellite claim is a long poll: the server holds it open
   * until there is work or its wait runs out. A batch is answered only when
   * every call in it is, so a claim batched with anything holds that call for
   * the whole poll — a worker's fresh claim sat behind an open one for 25
   * seconds while a queued job waited. Claims go out one per request.
   */
  it("never batches a satellite claim, which holds its request open", async () => {
    const paths: string[] = [];
    const fetchSpy = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(new Request(input as RequestInfo, init).url);
      const path = url.pathname.replace(/^.*\/api\/trpc\//, "");
      paths.push(path);
      const body = url.searchParams.has("batch")
        ? path.split(",").map(() => ({ result: { data: null } }))
        : { result: { data: null } };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const trpc = createTrpcClient({
      host: HOST,
      tokenProvider: fakeTokenProvider(async () => ok("AT-1")),
      fetch: fetchSpy,
    });

    await Promise.all([
      trpc.satellites.claim.mutate({
        satellite: "box",
        capacity: 0,
        waitMs: 0,
      }),
      trpc.satellites.claimFenced.mutate({
        satellite: "box",
        capacity: 1,
        waitMs: 0,
        incarnation: "22222222-2222-4222-8222-222222222222",
      }),
      trpc.satellites.heartbeat.mutate({ satellite: "box", running: [] }),
    ]);

    expect(paths.filter((p) => p === "satellites.claim")).toHaveLength(1);
    expect(paths.filter((p) => p === "satellites.claimFenced")).toHaveLength(1);
    expect(
      paths.some(
        (p) =>
          p.includes(",") &&
          (p.includes("satellites.claim") ||
            p.includes("satellites.claimFenced")),
      ),
    ).toBe(false);
  });

  it("aborts before the wire when tokenProvider returns not-logged-in — no HTTP request fires", async () => {
    const captured: Request[] = [];
    const fetchSpy = vi.fn(mockFetch(captured));
    const tp = fakeTokenProvider(async () =>
      err({ kind: "not-logged-in" as const, host: HOST }),
    );
    const trpc = createTrpcClient({
      host: HOST,
      tokenProvider: tp,
      fetch: fetchSpy,
    });

    let caught: unknown;
    try {
      await trpc.agents.list.query();
    } catch (e) {
      caught = e;
    }

    const cause = (caught as { cause?: unknown }).cause;
    expect(cause).toBeInstanceOf(AuthRequiredAtTransportError);
    expect((cause as AuthRequiredAtTransportError).message).toBe(
      `not logged in to ${HOST}`,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  /**
   * TEST_SCENARIO: an agent the api-server could not start answers a call
   * through it with its own error body, not a tRPC one. The client reports
   * why the agent is unavailable — the server's sentence — rather than failing
   * to parse the body, which read "Unable to transform response from
   * server" for an agent waiting for memory.
   */
  it("reports why an agent is unavailable", async () => {
    const refused = (async () =>
      new Response(
        JSON.stringify({
          error: AGENT_UNREACHABLE,
          reason: "over-budget",
          message: "your VM agents' memory is full",
        }),
        { status: 502, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;
    const trpc = createAgentTrpcClient({
      host: HOST,
      agentId: "agent-0123456789abcdef",
      tokenProvider: fakeTokenProvider(async () => ok("AT-1")),
      fetch: refused,
    });

    await expect(
      trpc.ssh.authorizeKey.mutate({ publicKey: "ssh-ed25519 AAAA" }),
    ).rejects.toThrow(
      "the agent is unavailable: your VM agents' memory is full",
    );
  });

  /**
   * TEST_SCENARIO: The configured server permanently redirects to a new
   * host. fetch follows the redirect but drops the bearer header across
   * origins, so the new host answers 401 to every call. The error names the
   * new host instead of calling a fresh login an expired session.
   */
  it("names the new host when a cross-origin redirect drops the bearer", async () => {
    const trpc = createTrpcClient({
      host: "https://old.test/",
      tokenProvider: fakeTokenProvider(async () => ok("AT-1")),
      fetch: (async () =>
        Object.defineProperties(
          new Response(JSON.stringify({ error: "unauthorized" }), {
            status: 401,
            headers: { "content-type": "application/json" },
          }),
          {
            redirected: { value: true },
            url: { value: "https://new.test/api/trpc/agents.list" },
          },
        )) as unknown as typeof fetch,
    });

    await expect(trpc.agents.list.query()).rejects.toThrow(
      "https://old.test/ moved to https://new.test/",
    );
  });

  /**
   * TEST_SCENARIO: A gateway in front of the api-server answers an agent call
   * with an HTML error page. The client names the HTTP status instead of
   * throwing a JSON parse error such as "Unexpected token '<'".
   */
  it("names the status of an HTML error page instead of failing to parse it", async () => {
    const trpc = createAgentTrpcClient({
      host: HOST,
      agentId: "agent-0123456789abcdef",
      tokenProvider: fakeTokenProvider(async () => ok("AT-1")),
      fetch: (async () =>
        new Response("<html><body>504</body></html>", {
          status: 504,
          statusText: "Gateway Timeout",
          headers: { "content-type": "text/html" },
        })) as unknown as typeof fetch,
    });

    await expect(trpc.files.listDirs.query({ paths: [""] })).rejects.toThrow(
      "the server answered HTTP 504 Gateway Timeout with a body that is not an API response",
    );
  });
});
