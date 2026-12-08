import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { OwningAgentEnvironments } from "../../modules/environments/index.js";
import {
  createEnvironmentCapabilitiesLoader,
  mountMcpRoutes,
  type MountMcpDeps,
} from "../../apps/harness-api-server/mcp-endpoint.js";

vi.mock("../../core/security-log.js", () => ({ securityLog: () => {} }));

// TEST_OVERVIEW: the per-agent MCP endpoint must be stateless, so that any api-server replica can serve any harness call. The waypoint in front of the api-server load-balances every request on its own, so an endpoint holding streamable-HTTP sessions in process answers only the requests that happen to reach the replica holding the session; the harness then comes up without its outbound tools, and a Slack turn runs to the end and posts nothing, because a reply reaches Slack only through the reply tool. Each mounted app here stands for one replica — mountMcpRoutes carries whatever per-process state the endpoint keeps. Each verified request also resolves the owner's Environments feature flag once for both kept sub-agents and Environment tools, with degraded-mode isolation between flag reads and agent lookups.

const AGENT = "agent-1";
const URL_ = `http://harness/api/agents/${AGENT}/mcp`;

function replica(overrides: Partial<MountMcpDeps> = {}) {
  const app = new Hono();
  mountMcpRoutes(app, {
    channelManager: {
      supportsUserLookup: async () => false,
      supportsMessageReactions: async () => false,
    },
    readAgent: async () => ({
      metadata: {
        labels: { "agent-platform.ai/owner": "owner-1" },
        uid: "u",
      },
      spec: {},
    }),
    namespace: "platform",
    composeSkills: () => ({}),
    schedulesServiceFor: () => ({}),
    artifactLibraryFor: () => ({}),
    invocationsServiceFor: () => ({}),
    driverOpsFor: () => ({}),
    subAgentAwaitsFor: () => ({}),
    carriesInspectorRole: async () => false,
    readsChannelHistory: async () => false,
    chatFormPreferences: async () => null,
    caseStudySubmissions: {},
    caseStudyInspection: {},
    agentImage: async () => null,
    environmentCapabilities: async () => ({
      keptSubAgents: false,
      environments: null,
    }),
    agentTelemetry: {},
    spendStatusFor: async () => ({}),
    satelliteOps: { granted: async () => [] },
    satelliteMounts: {
      filesFor: async () => [],
      isPresent: async () => false,
    },
    satelliteWaitDeadlineMs: 240_000,
    sessionMessages: {},
    agentSecretRequestsFor: () => ({}),
    egressProposalsFor: () => ({}),
    ...overrides,
  } as unknown as MountMcpDeps);
  return app;
}

async function rpc(app: Hono, method: string, params?: unknown) {
  const res = await app.request(URL_, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await res.text();
  const line = body.split("\n").find((l) => l.startsWith("data:"));
  return {
    status: res.status,
    sessionId: res.headers.get("mcp-session-id"),
    json: JSON.parse(line ? line.slice(5) : body),
  };
}

const INIT = {
  protocolVersion: "2024-11-05",
  capabilities: {},
  clientInfo: { name: "probe", version: "1" },
};

function stubOwningEnvironments(manage: boolean): OwningAgentEnvironments {
  return {
    manage,
    idleTimeout: { defaultMin: 30, maxMin: 120 },
    create: async () => ({}) as never,
    list: async () => [],
    shared: async () => [],
    update: async () => ({}) as never,
    wake: async () => {},
    delete: async () => {},
  };
}

describe("per-agent MCP endpoint — stateless across replicas", () => {
  // TEST_SCENARIO: a minted session id is the thing that would bind a harness to the single replica that minted it, so the endpoint must mint none.
  it("mints no session id, so nothing binds a harness to one replica", async () => {
    const { status, sessionId } = await rpc(replica(), "initialize", INIT);

    expect(status).toBe(200);
    expect(sessionId).toBeNull();
  });

  // TEST_SCENARIO: the waypoint routes each request on its own, so an agent's tool call regularly lands on a replica that never saw its initialize; that call must still be served.
  it("serves a call on a replica that never saw the initialize", async () => {
    const [a, b] = [replica(), replica()];
    await rpc(a, "initialize", INIT);

    const { status, json } = await rpc(b, "tools/list");

    expect(status).toBe(200);
    expect(json.result.tools.map((t: { name: string }) => t.name)).toContain(
      "reply",
    );
  });
});

describe("per-agent MCP endpoint — Environments capability loader", () => {
  // TEST_SCENARIO: each verified MCP request reads the owner's Environments feature flag once for both kept sub-agents and Environment tools, without caching across requests.
  it("reads the Environments feature flag once per verified MCP request", async () => {
    const environmentsFlagFor = vi.fn(async () => true);
    const readAgent = vi.fn(async () => ({ spec: {} }));
    const forOwningAgent = vi.fn(
      (_owner: string, _agentId: string, opts: { manage: boolean }) =>
        stubOwningEnvironments(opts.manage),
    );
    const app = replica({
      environmentCapabilities: createEnvironmentCapabilitiesLoader({
        environmentsFlagFor,
        servesEnvironments: true,
        readAgent,
        forOwningAgent,
      }),
    });

    const first = await rpc(app, "tools/list");
    expect(first.status).toBe(200);
    const firstNames = first.json.result.tools.map(
      (t: { name: string }) => t.name,
    );
    expect(firstNames).toContain("run_subagent");
    expect(firstNames).toContain("create_environment");
    expect(firstNames).toContain("list_environments");
    expect(environmentsFlagFor).toHaveBeenCalledTimes(1);
    expect(readAgent).toHaveBeenCalledWith(AGENT, "owner-1");
    expect(forOwningAgent).toHaveBeenCalledWith("owner-1", AGENT, {
      manage: true,
    });

    await rpc(app, "tools/list");
    expect(environmentsFlagFor).toHaveBeenCalledTimes(2);
  });

  // TEST_SCENARIO: when the owner has Environments off on an install that serves Environments, the agent still sees shared Environments via list_environments and does not get kept sub-agent tools, with one flag read.
  it("preserves shared-Environment listing when the flag is off and servesEnvironments is true", async () => {
    const environmentsFlagFor = vi.fn(async () => false);
    const forOwningAgent = vi.fn(
      (_owner: string, _agentId: string, opts: { manage: boolean }) =>
        stubOwningEnvironments(opts.manage),
    );
    const app = replica({
      environmentCapabilities: createEnvironmentCapabilitiesLoader({
        environmentsFlagFor,
        servesEnvironments: true,
        readAgent: async () => ({ spec: {} }),
        forOwningAgent,
      }),
    });

    const { status, json } = await rpc(app, "tools/list");
    expect(status).toBe(200);
    const names = json.result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain("list_environments");
    expect(names).not.toContain("create_environment");
    expect(names).not.toContain("run_subagent");
    expect(environmentsFlagFor).toHaveBeenCalledTimes(1);
    expect(forOwningAgent).toHaveBeenCalledWith("owner-1", AGENT, {
      manage: false,
    });
  });

  // TEST_SCENARIO: when the feature-flag read fails, both kept sub-agent and Environment surfaces are withheld for that request.
  it("withholds both surfaces when the feature-flag read fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const readAgent = vi.fn(async () => ({ spec: {} }));
    const app = replica({
      environmentCapabilities: createEnvironmentCapabilitiesLoader({
        environmentsFlagFor: async () => {
          throw new Error("flag db down");
        },
        servesEnvironments: true,
        readAgent,
        forOwningAgent: (_o, _a, opts) => stubOwningEnvironments(opts.manage),
      }),
    });

    try {
      const { status, json } = await rpc(app, "tools/list");
      expect(status).toBe(200);
      const names = json.result.tools.map((t: { name: string }) => t.name);
      expect(names).not.toContain("run_subagent");
      expect(names).not.toContain("create_environment");
      expect(names).not.toContain("list_environments");
      expect(readAgent).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  // TEST_SCENARIO: when the agent lookup fails after a successful flag read, the known keptSubAgents boolean is preserved and only Environment tools are withheld.
  it("keeps keptSubAgents when agent lookup fails after a successful flag read", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const environmentsFlagFor = vi.fn(async () => true);
    const app = replica({
      environmentCapabilities: createEnvironmentCapabilitiesLoader({
        environmentsFlagFor,
        servesEnvironments: true,
        readAgent: async () => {
          throw new Error("agent lookup down");
        },
        forOwningAgent: (_o, _a, opts) => stubOwningEnvironments(opts.manage),
      }),
    });

    try {
      const { status, json } = await rpc(app, "tools/list");
      expect(status).toBe(200);
      const names = json.result.tools.map((t: { name: string }) => t.name);
      expect(names).toContain("run_subagent");
      expect(names).not.toContain("create_environment");
      expect(names).not.toContain("list_environments");
      expect(environmentsFlagFor).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });
});
