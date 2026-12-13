import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TRPCError } from "@trpc/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import type { AgentRuntimeContext } from "agent-runtime-api";
import { appRouter as runtimeRouter } from "agent-runtime-api/router";
import {
  accountOfUser,
  type Agent,
  type AgentsService,
  type ApiContext,
  type Authenticated,
  type Permission,
  type Target,
} from "api-server-api";
import { appRouter } from "api-server-api/router";
import { ownedAgents } from "./owned-agents.js";

export const FIXTURE_CALLER: Authenticated = {
  principal: {
    kind: "user",
    id: "fixture-user",
    verifiedEmail: null,
    operator: false,
  },
  credential: { kind: "session" },
};

export function makeAgent(overrides: Partial<Agent> = {}): Agent {
  const name = overrides.name ?? "demo";
  return {
    id: "agent-0000000000000001",
    name,
    templateId: "claude-code",
    spec: { name, image: "" },
    state: "running",
    effectiveHibernationTimeoutMin: 60,
    features: { liveUpdates: true },
    stopRequested: false,
    disabled: false,
    overBudget: false,
    podRestarts: 0,
    contributionFailures: [],
    workspaceFailures: [],
    unsupportedContributionKinds: [],
    channels: [],
    restricted: false,
    ...overrides,
  };
}

export interface FakeApiServerOptions {
  agents?: Partial<AgentsService>;
  ctx?: Record<string, unknown>;
  /* UNIT_BOUNDARY_DESCRIPTION: the permissions the fake server refuses, as the enforcement point refuses a key that does not hold them, given what the call names them on; every other call is allowed. */
  refuses?: (permission: Permission, target: Target) => boolean;
  version?: { serverVersion: string; minClientVersion: string };
  expectAuthorization?: string;
  onRequest?: (
    req: IncomingMessage,
    res: ServerResponse,
  ) => Promise<boolean> | boolean;
  runtime?: {
    agentId: string;
    ctx: Record<string, unknown>;
  };
  onError?: () => void;
}

export interface FakeApiServer {
  url: string;
  server: Server;
  close: () => Promise<void>;
}

export async function startFakeApiServer(
  opts: FakeApiServerOptions = {},
): Promise<FakeApiServer> {
  const target: Record<string, unknown> = {
    terms: { isAccepted: async () => true },
    caller: FIXTURE_CALLER,
    access: {
      actor: FIXTURE_CALLER.principal,
      account: accountOfUser("fixture-user"),
      agents: "*",
    },
    ...(opts.agents ? { agents: ownedAgents(opts.agents) } : {}),
  };

  const ctx = new Proxy(target, {
    get(t, prop, receiver) {
      if (prop in t) return Reflect.get(t, prop, receiver);
      if (prop === "then") return undefined;
      throw new Error(
        `fake api-server: unexpected ctx access: ${String(prop)}`,
      );
    },
  }) as unknown as ApiContext;

  target.enforce = async (permission: Permission, on: Target) => {
    if (opts.refuses?.(permission, on))
      throw new TRPCError({
        code: "FORBIDDEN",
        message: `This key does not hold "${permission}".`,
      });
    return ctx;
  };
  if (opts.ctx) {
    Object.defineProperties(target, Object.getOwnPropertyDescriptors(opts.ctx));
  }

  const version = opts.version ?? {
    serverVersion: "1.0.0",
    minClientVersion: "0.0.0",
  };
  const runtimePrefix = opts.runtime
    ? `/api/agents/${opts.runtime.agentId}/trpc`
    : undefined;

  const server: Server = createServer(async (req, res) => {
    if (opts.onRequest && (await opts.onRequest(req, res))) return;

    if (req.url === "/api/version") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(version));
      return;
    }

    const isRuntime =
      runtimePrefix !== undefined && req.url?.startsWith(`${runtimePrefix}/`);
    const isApi = req.url?.startsWith("/api/trpc/");
    if (isRuntime || isApi) {
      if (
        opts.expectAuthorization !== undefined &&
        req.headers["authorization"] !== opts.expectAuthorization
      ) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      const chunks: Buffer[] = [];
      if (hasBody) {
        for await (const c of req) chunks.push(c as Buffer);
      }
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
      const headers = Object.fromEntries(
        Object.entries(req.headers).filter(
          (e): e is [string, string] => typeof e[1] === "string",
        ),
      );
      const request = new Request(`http://localhost${req.url}`, {
        method: req.method ?? "GET",
        headers,
        body,
      });
      const fetchRes = isRuntime
        ? await fetchRequestHandler({
            endpoint: runtimePrefix!,
            req: request,
            router: runtimeRouter,
            createContext: () =>
              opts.runtime!.ctx as unknown as AgentRuntimeContext,
            ...(opts.onError ? { onError: opts.onError } : {}),
          })
        : await fetchRequestHandler({
            endpoint: "/api/trpc",
            req: request,
            router: appRouter,
            createContext: () => ctx,
            ...(opts.onError ? { onError: opts.onError } : {}),
          });
      res.writeHead(
        fetchRes.status,
        Object.fromEntries(fetchRes.headers.entries()),
      );
      res.end(Buffer.from(await fetchRes.arrayBuffer()));
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const addr = server.address();
  if (typeof addr !== "object" || addr === null) {
    throw new Error("fixture failed to bind");
  }
  return {
    url: `http://127.0.0.1:${addr.port}`,
    server,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

export interface TempConfig {
  home: string;
  env: Record<string, string>;
}

export async function writeTempConfig(
  home: string,
  serverUrl: string,
): Promise<void> {
  const dir = join(home, ".config", "dam");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "config.toml"), `server = "${serverUrl}"\n`);
}

export async function withTempConfig<T>(
  serverUrl: string,
  fn: (cfg: TempConfig) => Promise<T>,
): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "dam-test-"));
  try {
    await writeTempConfig(home, serverUrl);
    return await fn({
      home,
      env: {
        HOME: home,
        PATH: process.env.PATH ?? "",
        DAM_TOKEN: "test-token",
      },
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

export async function withFakeApiServer<T>(
  opts: FakeApiServerOptions,
  fn: (fixture: FakeApiServer & TempConfig) => Promise<T>,
): Promise<T> {
  const fixture = await startFakeApiServer(opts);
  try {
    return await withTempConfig(fixture.url, (cfg) =>
      fn({ ...fixture, ...cfg }),
    );
  } finally {
    await fixture.close();
  }
}
