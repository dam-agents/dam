import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, it, expect, vi } from "vitest";
import { AGENT_UNREACHABLE } from "api-server-api";
import {
  AuthRequiredAtTransportError,
  createAgentTrpcClient,
  createTrpcClient,
} from "../modules/shared/trpc/trpc-client.js";
import { ok, err } from "../result.js";
import type { TokenProvider } from "../modules/auth/index.js";

const HOST = "http://api-server.localhost:4444";

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function listen(
  handle: (
    req: import("node:http").IncomingMessage,
    res: import("node:http").ServerResponse,
  ) => void,
): Promise<string> {
  const server: Server = createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => handle(req, res));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => {
    server.closeAllConnections();
    return new Promise<void>((r) => server.close(() => r()));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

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
      trpc.satellites.claimFenced.mutate({
        satellite: "box",
        capacity: 0,
        waitMs: 0,
        incarnation: "11111111-1111-4111-8111-111111111111",
      }),
      trpc.satellites.claimFenced.mutate({
        satellite: "box",
        capacity: 1,
        waitMs: 0,
        incarnation: "22222222-2222-4222-8222-222222222222",
      }),
      trpc.satellites.heartbeatFenced.mutate({
        satellite: "box",
        running: [],
        incarnation: "22222222-2222-4222-8222-222222222222",
      }),
    ]);

    expect(paths.filter((p) => p === "satellites.claimFenced")).toHaveLength(2);
    expect(
      paths.some(
        (p) => p.includes(",") && p.includes("satellites.claimFenced"),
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

  async function movedPair(status: number) {
    const asked: string[] = [];
    const elsewhere = await listen((req, res) => {
      asked.push(req.url ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ result: { data: null } }));
    });
    const moved = await listen((_req, res) => {
      res.writeHead(status, { location: `${elsewhere}/api/trpc` });
      res.end();
    });
    return {
      asked,
      trpc: createTrpcClient({
        host: moved,
        tokenProvider: fakeTokenProvider(async () => ok("AT-1")),
      }),
      reason: `${moved} moved to ${elsewhere}/`,
    };
  }

  // TEST_SCENARIO: a configured server answers a mutation with a redirect. The mutation carries what the user sent — a credential, an API key — so the CLI never contacts the server the redirect names, and it says where the install moved and what to run there.
  it("reports the move on a mutation without contacting the new server", async () => {
    const { asked, trpc, reason } = await movedPair(307);

    await expect(
      trpc.satellites.heartbeatFenced.mutate({
        satellite: "box",
        running: [],
        incarnation: "22222222-2222-4222-8222-222222222222",
      }),
    ).rejects.toThrow(reason);
    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: a read is redirected too, and one of them carries a request id in its query. The CLI reports the move instead of following it to the new server.
  it("reports the move on a read without contacting the new server", async () => {
    const { asked, trpc, reason } = await movedPair(302);

    await expect(trpc.agents.list.query()).rejects.toThrow(reason);
    expect(asked).toEqual([]);
  });

  // TEST_SCENARIO: a plain http install answers with the https address it moved to. The CLI reports the move, instead of a bare transport failure.
  it("reports an http to https move with the login for the new address", async () => {
    const moved = await listen((_req, res) => {
      res.writeHead(301, {
        location: "https://dam.example/api/trpc/agents.list",
      });
      res.end();
    });
    const trpc = createTrpcClient({
      host: moved,
      tokenProvider: fakeTokenProvider(async () => ok("AT-1")),
    });

    await expect(trpc.agents.list.query()).rejects.toThrow(
      `${moved} moved to https://dam.example/`,
    );
  });
});

describe("the trpc client and a refused redirect", () => {
  // TEST_SCENARIO: a redirect the CLI does not follow leaves a body nobody reads. It is cancelled before the call fails, so the connection is released instead of held open by an unused response.
  it("cancels the redirect's body", async () => {
    let cancelled = false;
    const trpc = createTrpcClient({
      host: HOST,
      tokenProvider: fakeTokenProvider(async () => ok("AT-1")),
      fetch: async () =>
        new Response(
          new ReadableStream({
            cancel() {
              cancelled = true;
            },
          }),
          { status: 307, headers: { location: "/next" } },
        ),
    });

    await expect(trpc.agents.list.query()).rejects.toThrow(
      "redirect refused (HTTP 307)",
    );
    expect(cancelled).toBe(true);
  });
});

describe("the trpc client and a redirect it cannot explain", () => {
  const tokenProvider: TokenProvider = {
    getValidAccessToken: async () => ok("AT-1"),
  };

  // TEST_SCENARIO: a relative Location names no other server, and the redirect's own body is a well-formed tRPC result. The call fails by its status instead of passing that body off as the answer, and the relative target is never requested.
  it("refuses a relative Location even when its body looks like a result", async () => {
    const asked: string[] = [];
    const server = await listen((req, res) => {
      asked.push(req.url ?? "");
      res.writeHead(307, {
        location: "/next",
        "content-type": "application/json",
      });
      res.end(JSON.stringify([{ result: { data: [] } }]));
    });
    const trpc = createTrpcClient({ host: server, tokenProvider });

    await expect(trpc.agents.list.query()).rejects.toThrow(
      "redirect refused (HTTP 307)",
    );
    expect(asked.some((path) => path.startsWith("/next"))).toBe(false);
    expect(asked).toHaveLength(1);
  });
});
