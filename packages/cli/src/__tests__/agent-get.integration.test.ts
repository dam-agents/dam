import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { runDam, spawnDam } from "./run-dam.js";
import { ownedAgents } from "./owned-agents.js";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { appRouter } from "api-server-api/router";
import {
  ALL_SCOPES,
  type Agent,
  type ApiContext,
  type UserIdentity,
} from "api-server-api";

const FIXTURE_USER: UserIdentity = {
  sub: "fixture-user",
  preferredUsername: "fixture-user",
  scopes: ALL_SCOPES,
  agentIds: "*",
};

async function startFixture(opts: {
  list?: () => Promise<Agent[]>;
  get?: (id: string) => Promise<Agent | null>;
}): Promise<{ url: string; close: () => Promise<void> }> {
  const agents = ownedAgents({
    list: opts.list ?? (async () => []),
    get: opts.get ?? (async () => null),
  });

  const invocationsQuery = { listTargets: async () => [] };
  const terms = { isAccepted: async () => true };
  const ctx = new Proxy(
    {
      agents,
      invocationsQuery,
      terms,
      user: FIXTURE_USER,
      actOnAgent: async () => ({ ok: true, ctx }),
      acrossAgents: async () => ctx,
    } as Record<string, unknown>,
    {
      get(target, prop) {
        if (prop in target) return target[prop as string];
        if (prop === "then") return undefined;
        throw new Error(
          `fake api-server: unexpected ctx access: ${String(prop)}`,
        );
      },
    },
  ) as unknown as ApiContext;

  const server: Server = createServer(async (req, res) => {
    if (req.url === "/api/version") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({ serverVersion: "1.0.0", minClientVersion: "0.0.0" }),
      );
      return;
    }

    if (req.url?.startsWith("/api/trpc/")) {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const fetchReq = new Request(`http://localhost${req.url}`, {
        method: req.method!,
        headers: Object.entries(req.headers).reduce<Record<string, string>>(
          (acc, [k, v]) => {
            if (typeof v === "string") acc[k] = v;
            return acc;
          },
          {},
        ),
        body: body && body.length > 0 ? body : undefined,
      });
      const fetchRes = await fetchRequestHandler({
        endpoint: "/api/trpc",
        req: fetchReq,
        router: appRouter,
        createContext: () => ctx,
      });
      res.writeHead(
        fetchRes.status,
        Object.fromEntries(fetchRes.headers.entries()),
      );
      const buf = Buffer.from(await fetchRes.arrayBuffer());
      res.end(buf);
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  if (typeof addr !== "object" || addr === null) {
    throw new Error("fixture failed to bind");
  }
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: "agent-0000000000000001",
    name: "demo",
    templateId: "claude-code",
    spec: {
      name: overrides.name ?? "demo",
      image: "",
    },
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
    ...overrides,
  };
}

describe("dam agent get (integration)", () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "dam-agentget-"));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  afterAll(async () => {});

  async function configureServer(url: string) {
    const dir = join(home, ".config", "dam");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "config.toml"), `server = "${url}"\n`);
  }

  it("get by id: prints the vertical layout, exit 0", async () => {
    const agent = makeAgent({
      id: "agent-0000000000000042",
      name: "prod",
      templateId: "claude-code",
      spec: {
        name: "prod",
        image: "registry.example.com/claude-code:latest",
        description: "My prod environment",
      },
    });
    const fixture = await startFixture({
      get: async (id) => (id === "agent-0000000000000042" ? agent : null),
    });
    try {
      await configureServer(fixture.url);

      const r = await runDam(["agent", "get", "agent-0000000000000042"], {
        HOME: home,
        PATH: process.env.PATH ?? "",
        DAM_TOKEN: "test-token",
      });

      expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
      expect(r.stdout).toMatch(/^NAME:\s+prod$/m);
      expect(r.stdout).toMatch(/^ID:\s+agent-0000000000000042$/m);
      expect(r.stdout).toMatch(/^TEMPLATE:\s+claude-code$/m);
      expect(r.stdout).toMatch(
        /^IMAGE:\s+registry\.example\.com\/claude-code:latest$/m,
      );
      expect(r.stdout).toMatch(/^STATE:\s+running$/m);
      expect(r.stdout).toMatch(/^DESCRIPTION:\s+My prod environment$/m);
    } finally {
      await fixture.close();
    }
  });

  it("get by name: same output, resolver picks the right agent", async () => {
    const agent = makeAgent({ id: "agent-0000000000000077", name: "staging" });
    const fixture = await startFixture({
      list: async () => [makeAgent({ id: "agent-99", name: "prod" }), agent],
    });
    try {
      await configureServer(fixture.url);

      const r = await runDam(["agent", "get", "staging"], {
        HOME: home,
        PATH: process.env.PATH ?? "",
        DAM_TOKEN: "test-token",
      });

      expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
      expect(r.stdout).toMatch(/^NAME:\s+staging$/m);
      expect(r.stdout).toMatch(/^ID:\s+agent-0000000000000077$/m);
    } finally {
      await fixture.close();
    }
  });

  it("get: says why the agent last restarted", async () => {
    const agent = makeAgent({
      id: "agent-0000000000000042",
      podRestartReason: "GuestStoppedAnswering",
      podTerminationReason: "out of memory (OOMKilled)",
      podTerminationCode: "OutOfMemory",
    });
    const fixture = await startFixture({
      get: async () => agent,
    });
    try {
      await configureServer(fixture.url);

      const r = await runDam(["agent", "get", "agent-0000000000000042"], {
        HOME: home,
        PATH: process.env.PATH ?? "",
        DAM_TOKEN: "test-token",
      });

      expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
      expect(r.stdout).toMatch(
        /^LAST RESTART:\s+out of memory \(OOMKilled\)$/m,
      );
    } finally {
      await fixture.close();
    }
  });

  it("get: words a restart reason that has no termination cause", async () => {
    const agent = makeAgent({
      id: "agent-0000000000000042",
      podRestartReason: "HomeVolumeFull",
    });
    const fixture = await startFixture({
      get: async () => agent,
    });
    try {
      await configureServer(fixture.url);

      const r = await runDam(["agent", "get", "agent-0000000000000042"], {
        HOME: home,
        PATH: process.env.PATH ?? "",
        DAM_TOKEN: "test-token",
      });

      expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
      expect(r.stdout).toMatch(/^LAST RESTART:\s+its storage was full$/m);
    } finally {
      await fixture.close();
    }
  });

  it("get by id 404: stderr references the id, exit 5", async () => {
    const fixture = await startFixture({
      get: async () => null,
    });
    try {
      await configureServer(fixture.url);

      const r = await spawnDam(["agent", "get", "agent-00000000deadbeef"], {
        HOME: home,
        PATH: process.env.PATH ?? "",
        DAM_TOKEN: "test-token",
      });

      expect(r.exitCode).toBe(5);
      expect(r.stderr).toContain("no agent with id `agent-00000000deadbeef`");
    } finally {
      await fixture.close();
    }
  });

  it("get by name not-found: stderr references the name, exit 5", async () => {
    const fixture = await startFixture({
      list: async () => [makeAgent({ name: "staging" })],
    });
    try {
      await configureServer(fixture.url);

      const r = await runDam(["agent", "get", "prod"], {
        HOME: home,
        PATH: process.env.PATH ?? "",
        DAM_TOKEN: "test-token",
      });

      expect(r.exitCode).toBe(5);
      expect(r.stderr).toContain('no agent named "prod"');
    } finally {
      await fixture.close();
    }
  });

  it("get by name ambiguous: stderr lists matches, exit 5", async () => {
    const fixture = await startFixture({
      list: async () => [
        makeAgent({ id: "agent-A", name: "prod" }),
        makeAgent({ id: "agent-B", name: "prod" }),
        makeAgent({ id: "agent-C", name: "other" }),
      ],
    });
    try {
      await configureServer(fixture.url);

      const r = await runDam(["agent", "get", "prod"], {
        HOME: home,
        PATH: process.env.PATH ?? "",
        DAM_TOKEN: "test-token",
      });

      expect(r.exitCode).toBe(5);
      expect(r.stderr).toContain('multiple agents named "prod"');
      expect(r.stderr).toContain("agent-A");
      expect(r.stderr).toContain("agent-B");
      expect(r.stderr).not.toContain("agent-C");
      expect(r.stderr).toContain("hint: specify by id instead");
    } finally {
      await fixture.close();
    }
  });

  it("--json output: raw agent on stdout", async () => {
    const agent = makeAgent({ id: "agent-0000000000000042", name: "prod" });
    const fixture = await startFixture({
      get: async () => agent,
    });
    try {
      await configureServer(fixture.url);

      const r = await runDam(
        ["agent", "get", "agent-0000000000000042", "--json"],
        {
          HOME: home,
          PATH: process.env.PATH ?? "",
          DAM_TOKEN: "test-token",
        },
      );

      expect(r.exitCode, `stderr: ${r.stderr}`).toBe(0);
      const parsed = JSON.parse(r.stdout) as { id: string; name: string };
      expect(parsed).toMatchObject({
        id: "agent-0000000000000042",
        name: "prod",
      });
    } finally {
      await fixture.close();
    }
  });
});
