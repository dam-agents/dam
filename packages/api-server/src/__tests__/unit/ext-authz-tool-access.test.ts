// TEST_OVERVIEW: the tool access of a grant at the ext_authz gate, which the tool-access policy in the OPA sidecar decides. Most scenarios fake the sidecar at its HTTP boundary with the gate's earlier decision, which the policy's tests prove it reproduces; the last ones run the chart's policy in a real OPA, and show the gate fails closed: a sidecar it cannot reach, one with no data, or one whose data is older than the last change refuses the call with a retry and sends nothing. Each Agent's grant of an MCP Connection gives each tool one rule: allow sends the call, ask holds it as a tool-call approval, and block refuses it. The rule of a tool is its override, else the rule of the read tools for a read tool, else the rule of every other tool, which a tool the read list does not name takes too. A grant that stores no access follows its Connection's tool mode: read only allows the read tools and blocks the rest, needs approval allows the read tools and asks for the rest, and allow all limits nothing. A blocked call is answered with a JSON-RPC error the agent can read that names the Connection and says the tool is blocked for this agent, and it is never sent on, even when an egress rule allows the host. A call that asks waits as a tool-call approval that names the tool and its arguments: approve once sends it, and deny once, the end of the hold window or a channel turn nobody attends answers it with a JSON-RPC error. The same call sent again within the approval's hold window joins it, and a batch with such a call is refused, since one approval answers one call; a batch of allowed calls only passes. A new approval also names the call's target, which the Connection's Template looks up; a lookup that fails or takes more than two seconds files the approval without a name. A held call whose client goes away stops waiting and leaves the approval pending. Each approve once makes exactly one call: the held call it releases, or else the next identical call sent before the hold window ends. The access is read once on every request, and each Agent gets the rules of its own grant. A request that names no Connection gets for each tool the strictest rule among the Agent's grants on the host: block, then ask, then allow. A request that names a Connection the Agent holds no grant of is refused, so a gateway that still carries a revoked Connection's credential does not spend it,  A body the gateway did not send, or that is not one strict JSON document, is refused rather than passed, and so is a TLS request with a body that comes without its server name while the Agent holds a grant that limits tool calls.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { Connection, GrantToolAccess, ToolMode } from "api-server-api";
import { createExtAuthzGate } from "../../modules/approvals/services/ext-authz-gate.js";
import type { MatchedEgressRule } from "../../modules/approvals/services/ext-authz-gate.js";
import {
  createToolAccessGate,
  type ToolAccessDecisions,
} from "../../modules/approvals/services/tool-access-gate.js";
import type { GatewayBody } from "../../modules/approvals/domain/check-body.js";
import {
  heldToolAccess,
  toolAccessFor,
  type GrantedConnection,
} from "../../modules/connections/domain/tool-access.js";
import type { ToolCallLabels } from "../../modules/approvals/services/tool-call-hold.js";
import {
  makeFakeApprovalsBus,
  makeFakeApprovalsRepo,
  noToolCallLabels,
} from "../helpers/approvals-fakes.js";
import {
  fakeOpaDecisionsOf,
  opaDecisionsOf,
  startOpa,
  toolAccessDataOfGrants,
  type RunningOpa,
} from "../helpers/opa.js";
import { createOpaClient } from "../../modules/tool-policy/infrastructure/opa-client.js";
import {
  createOpaToolDecisions,
  TOOL_ACCESS_DATA_PATH,
} from "../../modules/tool-policy/infrastructure/opa-tool-decisions.js";

const unlinkedReach = { reachOf: async () => "unlinked" as const };

function withTurnKinds<T extends object>(attendance: T) {
  return {
    channelTurnKinds: async () => [],
    hasAddressedTurn: async () => false,
    hasReleasedTurn: async () => false,
    ...attendance,
  };
}

const HOST = "mcp.example.com";
const OTHER_HOST = "api.example.com";

const template = {
  toolAccess: { readTools: ["notes_search", "notes_read"] },
  defaultToolMode: "read-only" as const,
  authKind: "oauth" as const,
  contributions: [
    { kind: "mcp-entry" as const, name: "notes", url: `https://${HOST}/mcp` },
  ],
};

function grantOf(
  id: string,
  opts: {
    mode?: ToolMode;
    templateId?: string;
    access?: GrantToolAccess;
    host?: string;
  } = {},
): GrantedConnection {
  const serverHost = opts.host ?? HOST;
  const connection = {
    id,
    ownerId: "user-1",
    templateId: opts.templateId ?? "notes",
    name: `${id}-name`,
    inputs: {},
    auth: {
      kind: "oauth",
      clientId: "cid",
      scopes: [],
      accessTokenRef: { storeId: "test", path: id, field: "access_token" },
    },
    contributions: [
      {
        kind: "egress-inject",
        host: serverHost,
        headerName: "Authorization",
        valueFormat: "Bearer {value}",
      },
      { kind: "mcp-entry", name: id, url: `https://${serverHost}/mcp` },
    ],
    ...(opts.mode
      ? {
          toolAccess: {
            mode: opts.mode,
            tools: null,
            listedAt: null,
            listError: null,
          },
        }
      : {}),
  } as unknown as Connection;
  return { connection, toolAccess: opts.access ?? null, channels: null };
}

function bodyOf(value: unknown): GatewayBody {
  return {
    sent: true,
    partial: false,
    bytes:
      value instanceof Uint8Array
        ? value
        : new TextEncoder().encode(
            typeof value === "string" ? value : JSON.stringify(value),
          ),
  };
}

function toolCall(
  name: unknown,
  id: number | string = 1,
  args?: Record<string, unknown>,
) {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, ...(args ? { arguments: args } : {}) },
  };
}

const templateOf = (templateId: string) =>
  templateId === "notes" ? template : undefined;

function world(
  granted: GrantedConnection[],
  opts: {
    channelTurn?: boolean;
    labels?: ToolCallLabels;
    otherAgents?: Record<string, GrantedConnection[]>;
    identityOf?: (agentId: string) => string;
    environment?: string;
    rule?: { verdict: "allow" | "deny"; rule: MatchedEgressRule } | null;
    platformAuthorities?: readonly string[];
    onRuleMatch?: () => void;
    decisions?: ToolAccessDecisions;
  } = {},
) {
  const reads: string[] = [];
  const ruleReads: string[] = [];
  const repo = makeFakeApprovalsRepo();
  const bus = makeFakeApprovalsBus();
  const gate = createExtAuthzGate({
    repo: repo.repo,
    bus: bus.bus,
    cardReach: unlinkedReach,
    attendance: withTurnKinds({
      hasOpenChannelTurn: async () => opts.channelTurn === true,
      hasInteractiveSession: async () => false,
    }),
    identityResolver: {
      resolve: async (agentId) => ({
        ownerSub: "user-1",
        agentId: opts.identityOf?.(agentId) ?? agentId,
        ...(opts.environment ? { environment: opts.environment } : {}),
      }),
    },
    ruleMatcher: {
      match: async (_agentId: string, host: string) => {
        ruleReads.push(host);
        opts.onRuleMatch?.();
        return opts.rule === undefined
          ? {
              verdict: "allow" as const,
              rule: { host: "*", method: "*", pathPattern: "*" },
            }
          : opts.rule;
      },
    },
    providerScopes: { covers: async () => false },
    holdSeconds: 30,
    spend: { checkCall: async () => ({ verdict: "allow" as const }) },
    questions: { ask: async () => {} },
    platformAllowedAuthorities: opts.platformAuthorities ?? [],
    toolAccess: createToolAccessGate({
      connections: {
        forAgent: async (agentId) => {
          reads.push(agentId);
          const held = [
            ...(agentId === "agent-1"
              ? granted
              : (opts.otherAgents?.[agentId] ?? [])),
          ];
          return {
            limiting: (request) => toolAccessFor(held, templateOf, request),
            held: () => heldToolAccess(held, templateOf),
            granted: (connectionId) =>
              held.some((grant) => grant.connection.id === connectionId),
          };
        },
      },
      decisions:
        opts.decisions ??
        fakeOpaDecisionsOf(
          () => ({ ...opts.otherAgents, "agent-1": granted }),
          templateOf,
        ),
      people: { of: async () => [] },
    }),
    toolCallLabels: opts.labels ?? noToolCallLabels,
  });
  const send = (
    body: GatewayBody | undefined,
    opts: {
      agentId?: string;
      connectionId?: string | null;
      method?: string;
      path?: string;
      host?: string;
      tlsHost?: string | null;
      tls?: boolean;
      signal?: AbortSignal;
    } = {},
  ) =>
    gate.gateRequest({
      agentId: opts.agentId ?? "agent-1",
      host: opts.host ?? HOST,
      port: 443,
      tls: opts.tls ?? true,
      method: opts.method ?? "POST",
      path: opts.path ?? "/mcp",
      body,
      connectionId: opts.connectionId ?? null,
      tlsHost: opts.tlsHost === undefined ? (opts.host ?? HOST) : opts.tlsHost,
      signal: opts.signal,
    });
  return { send, reads, ruleReads, granted, repo, bus };
}

function refusalOf(
  decision: Awaited<ReturnType<ReturnType<typeof world>["send"]>>,
) {
  if (typeof decision === "string") throw new Error(`not refused: ${decision}`);
  expect(decision.basis).toBe("tool-access");
  return decision.response;
}

describe("a grant that follows a read-only Connection at the gate", () => {
  // TEST_SCENARIO: the owner left the Connection read only. Reading must still work, so a call of a tool on the Template's read list goes on to the gate's other checks, where the egress rule allows it.
  it("passes a call of a read tool", async () => {
    const { send } = world([grantOf("conn-a")]);
    expect(
      await send(bodyOf(toolCall("notes_search")), { connectionId: "conn-a" }),
    ).toBe("allow");
  });

  // TEST_SCENARIO: the agent tries to write through a read-only Connection. The call must not leave, and the agent must be able to explain why: the answer is a JSON-RPC error for the same request id, on a successful HTTP reply, that names the tool, the Connection and the setting the owner changes.
  it("answers a call of a write tool with an error the agent can read", async () => {
    const { send } = world([grantOf("conn-a")]);
    const response = refusalOf(
      await send(bodyOf(toolCall("notes_write", 7)), {
        connectionId: "conn-a",
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("application/json");
    expect(response.headers["x-platform-refusal"]).toBe(
      "connection-tool-access",
    );
    const answer = JSON.parse(response.body);
    expect(answer).toMatchObject({ jsonrpc: "2.0", id: 7 });
    expect(answer.error.message).toContain(
      'the tool "notes_write" is blocked for this agent on the Connection "conn-a-name"',
    );
    expect(answer.error.message).toContain("tool access for the Connection");
    expect(answer.error.message).not.toContain("read only");
    expect(answer.error.message).toContain("egress gateway");
  });

  // TEST_SCENARIO: the server adds a tool after the read list was written. Nobody decided that it only reads, so a read-only Connection cannot call it.
  it("refuses a tool the read list does not name", async () => {
    const { send } = world([grantOf("conn-a")]);
    refusalOf(
      await send(bodyOf(toolCall("notes_new_tool")), {
        connectionId: "conn-a",
      }),
    );
  });

  // TEST_SCENARIO: the owner set the Connection to allow all. Nothing is limited, so a write tool passes.
  it("passes a write tool of a Connection that allows all", async () => {
    const { send } = world([grantOf("conn-a", { mode: "allow-all" })]);
    expect(
      await send(bodyOf(toolCall("notes_write")), { connectionId: "conn-a" }),
    ).toBe("allow");
  });

  // TEST_SCENARIO: the owner switches the Connection to read only while the agent runs. The gate reads the mode on every request, so the next call is refused with no restart.
  it("applies a changed choice to the next request", async () => {
    const { send, granted } = world([grantOf("conn-a", { mode: "allow-all" })]);
    const call = () =>
      send(bodyOf(toolCall("notes_write")), { connectionId: "conn-a" });
    expect(await call()).toBe("allow");
    granted[0] = grantOf("conn-a");
    refusalOf(await call());
  });

  // TEST_SCENARIO: the gateway adds a credential to a request that names no Connection when nothing contests the host. Such a request could carry the read-only Connection's credential, so it gets the strictest mode among the Agent's grants there.
  it("limits a request that names no Connection", async () => {
    const { send } = world([
      grantOf("conn-full", { mode: "allow-all" }),
      grantOf("conn-read"),
    ]);
    const write = bodyOf(toolCall("notes_write"));
    refusalOf(await send(write, { connectionId: null }));
    expect(await send(write, { connectionId: "conn-full" })).toBe("allow");
    refusalOf(await send(write, { connectionId: "conn-read" }));
  });

  // TEST_SCENARIO: an owner revokes a grant while the gateway still addresses the Connection's requests to the check, because it has not reloaded without it. Nothing holds the tool call, so the request is refused rather than sent with the Connection's credential, and an egress rule that allows the host does not change that.
  it("refuses a request that names a Connection the Agent does not hold", async () => {
    const { send } = world([grantOf("conn-a", { mode: "allow-all" })]);
    const response = refusalOf(
      await send(bodyOf(toolCall("notes_write")), {
        connectionId: "conn-gone",
      }),
    );
    expect(response.status).toBe(503);
    expect(response.headers["retry-after"]).toBe("5");
    expect(response.body).toContain("does not hold a grant of");
  });

  // TEST_SCENARIO: a request judged as another Agent, such as one from an Environment, names a Connection only that Agent holds. The gateway mounts a Connection's credential from the grant of the Agent that sends the request, so the request cannot carry one, and it is refused rather than judged under rules of a grant it does not hold.
  it("refuses a Connection the Agent holds no grant of, whoever the request is judged as", async () => {
    const { send } = world([grantOf("conn-a")], {
      identityOf: () => "agent-1",
      environment: "env-1",
    });
    refusalOf(
      await send(bodyOf(toolCall("notes_read")), {
        agentId: "agent-inside",
        connectionId: "conn-a",
      }),
    );
  });

  // TEST_SCENARIO: one POST carries several JSON-RPC messages and one of them calls a write tool. No part of the body is sent, so every request of the batch that has an id gets the error, as an array.
  it("refuses a whole batch that holds one write call", async () => {
    const { send } = world([grantOf("conn-a")]);
    const response = refusalOf(
      await send(
        bodyOf([
          toolCall("notes_read", 1),
          toolCall("notes_write", 2),
          { jsonrpc: "2.0", method: "notifications/initialized" },
        ]),
        { connectionId: "conn-a" },
      ),
    );
    const answers = JSON.parse(response.body);
    expect(answers.map((a: { id: number }) => a.id)).toEqual([1, 2]);
    expect(answers[0].error.message).toContain('"notes_write"');
    expect(answers[0].error.message).not.toContain('"notes_read"');
  });

  // TEST_SCENARIO: an MCP client also lists tools, opens its event stream and ends its session. None of these calls a tool, so a read-only Connection sends them all.
  it("passes the requests that call no tool", async () => {
    const { send } = world([grantOf("conn-a")]);
    const named = { connectionId: "conn-a" };
    for (const method of ["initialize", "tools/list", "ping"]) {
      expect(await send(bodyOf({ jsonrpc: "2.0", id: 1, method }), named)).toBe(
        "allow",
      );
    }
    expect(await send(undefined, { ...named, method: "GET" })).toBe("allow");
    expect(await send(undefined, { ...named, method: "DELETE" })).toBe("allow");
  });

  // TEST_SCENARIO: a body the gate cannot be sure about could hide a write call: a method spelled in another letter case, a call that names no tool, a repeated key that a server may read the other way, bytes that are not JSON. Each is refused rather than passed.
  it("refuses a body that could hide a write call", async () => {
    const { send } = world([grantOf("conn-a")]);
    const named = { connectionId: "conn-a" };
    refusalOf(
      await send(
        bodyOf({ ...toolCall("notes_write"), method: " Tools/Call " }),
        named,
      ),
    );
    refusalOf(await send(bodyOf(toolCall(undefined)), named));
    const repeated = refusalOf(
      await send(
        bodyOf(
          '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"notes_read","name" :"notes_write"}}',
        ),
        named,
      ),
    );
    expect(repeated.status).toBe(400);
    expect(
      refusalOf(await send(bodyOf(new Uint8Array([0xff, 0xfe])), named)).status,
    ).toBe(400);
    expect(refusalOf(await send(bodyOf('"tools/call"'), named)).status).toBe(
      400,
    );
    expect(
      refusalOf(
        await send(
          { ...bodyOf(toolCall("notes_read")), partial: true } as GatewayBody,
          named,
        ),
      ).status,
    ).toBe(400);
  });

  // TEST_SCENARIO: the gateway sends bodies only once its Secret asks for them. A POST whose headers declare a body that did not come with the check is never passed: the answer asks for a retry, which reaches the restarted gateway.
  it("asks for a retry when the gateway sent no body", async () => {
    const { send } = world([grantOf("conn-a")]);
    const response = refusalOf(
      await send({ sent: false, declared: true }, { connectionId: "conn-a" }),
    );
    expect(response.status).toBe(503);
    expect(response.headers["retry-after"]).toBe("5");
  });

  // TEST_SCENARIO: a POST that declares no body is still refused, because an HTTP/2 request can carry one without a length header. A retry would never pass, so the answer is a final 400, not the restart's 503.
  it("refuses a POST with no body for good", async () => {
    const { send } = world([grantOf("conn-a")]);
    const response = refusalOf(
      await send({ sent: false, declared: false }, { connectionId: "conn-a" }),
    );
    expect(response.status).toBe(400);
    expect(response.headers).not.toHaveProperty("retry-after");
  });

  // TEST_SCENARIO: the gateway picks the chain and its credential by the TLS server name, and the agent writes the Host header. A request to the MCP host with a Host header of another host is still limited, because the gate also looks up the server name.
  it("limits a request whose Host header names another host", async () => {
    const { send } = world([grantOf("conn-a")]);
    const response = refusalOf(
      await send(bodyOf(toolCall("notes_write")), {
        connectionId: "conn-a",
        host: "api.example.com",
        tlsHost: HOST,
      }),
    );
    expect(JSON.parse(response.body).error.message).toContain(`not by ${HOST}`);
  });

  // TEST_SCENARIO: one check looks up the limit for the server name and for the Host header, and for a gateway that sent no server name it also asks whether the Agent holds a limit on any host. The Agent's granted Connections are read from the database once for the whole check, not once for each of these questions; a request that waited for nothing is not checked again.
  it("reads the Agent's Connections once for each request", async () => {
    const { send, reads } = world([grantOf("conn-a")]);
    const write = bodyOf(toolCall("notes_write"));
    await send(write, {
      host: "api.example.com",
      tlsHost: "other.example.com",
    });
    expect(reads).toEqual(["agent-1"]);
    await send(write, { host: "api.example.com", tlsHost: null });
    expect(reads).toEqual(["agent-1", "agent-1"]);
  });

  // TEST_SCENARIO: the owner made the Connection read only, and its gateway has not restarted yet, so it sends neither the body nor the TLS server name. A POST with the Template's credential and a Host header of another host must not slip through in that window: the gate cannot see the real host, so it asks for a retry, which reaches the restarted gateway.
  it("asks for a retry when the gateway sent no server name", async () => {
    const { send } = world([grantOf("conn-a")]);
    const response = refusalOf(
      await send(bodyOf(toolCall("notes_write")), {
        host: "api.example.com",
        tlsHost: null,
      }),
    );
    expect(response.status).toBe(503);
    expect(response.headers["retry-after"]).toBe("5");
    expect(response.body).toContain("conn-a-name");
  });

  // TEST_SCENARIO: without a server name only a request that could change something is refused. Reads, a CONNECT that opens a tunnel, plain HTTP, which reaches no chain, and an Agent with no read-only Connection go on as before.
  it("refuses only a TLS request with a body when the server name is missing", async () => {
    const limited = world([grantOf("conn-a")]);
    const elsewhere = { host: "api.example.com", tlsHost: null };
    expect(await limited.send(undefined, { ...elsewhere, method: "GET" })).toBe(
      "allow",
    );
    expect(
      await limited.send(undefined, { ...elsewhere, method: "CONNECT" }),
    ).toBe("allow");
    expect(
      await limited.send(bodyOf(toolCall("notes_write")), {
        ...elsewhere,
        tls: false,
      }),
    ).toBe("allow");
    const full = world([grantOf("conn-a", { mode: "allow-all" })]);
    expect(await full.send(bodyOf(toolCall("notes_write")), elsewhere)).toBe(
      "allow",
    );
  });

  // TEST_SCENARIO: a server may match JSON keys in any letter case. A method under the key "Method", or a second tool name under "Name" next to "name", must not slip past the gate.
  it("reads keys in any letter case", async () => {
    const { send } = world([grantOf("conn-a")]);
    const named = { connectionId: "conn-a" };
    refusalOf(
      await send(
        bodyOf({
          jsonrpc: "2.0",
          id: 1,
          Method: "tools/call",
          Params: { NAME: "notes_write" },
        }),
        named,
      ),
    );
    const twoNames = refusalOf(
      await send(
        bodyOf({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "notes_read", Name: "notes_write" },
        }),
        named,
      ),
    );
    expect(twoNames.status).toBe(400);
  });

  // TEST_SCENARIO: a batch can also carry the client's answer to a request of the server. The refusal answers only the client's own requests, since an error for an id the client never asked about breaks a strict MCP client.
  it("answers no message that is the client's answer to the server", async () => {
    const { send } = world([grantOf("conn-a")]);
    const response = refusalOf(
      await send(
        bodyOf([
          { jsonrpc: "2.0", id: 5, result: {} },
          toolCall("notes_write", 6),
        ]),
        { connectionId: "conn-a" },
      ),
    );
    expect(JSON.parse(response.body).map((a: { id: number }) => a.id)).toEqual([
      6,
    ]);
  });

  // TEST_SCENARIO: an MCP client needs no PUT or PATCH. On a read-only Connection such a method could change something without a tool call the gate can read, so it is refused.
  it("refuses a method an MCP client does not use", async () => {
    const { send } = world([grantOf("conn-a")]);
    expect(
      refusalOf(
        await send(bodyOf({}), { connectionId: "conn-a", method: "PUT" }),
      ).status,
    ).toBe(403);
  });

  // TEST_SCENARIO: an unnamed request on a host where the Agent holds one Connection in needs approval and one in read only gets block for a write tool, which refuses at once and never asks a person for an approval they did not expect: its write call is refused, and only a write call that names the other Connection is held.
  it("picks block over ask for an unnamed request", async () => {
    const { send, repo } = world([
      grantOf("conn-ask", { mode: "needs-approval" }),
      grantOf("conn-read", { mode: "read-only" }),
    ]);
    refusalOf(
      await send(bodyOf(toolCall("notes_write")), { connectionId: null }),
    );
    expect(repo.inserts).toBe(0);
    void send(bodyOf(toolCall("notes_write")), { connectionId: "conn-ask" });
    await flushMicrotasks();
    expect(repo.inserts).toBe(1);
  });

  // TEST_SCENARIO: the limit belongs to the Connection's MCP host and to a Connection that does not allow all. A request to another host, or of an Agent whose Connection there allows all, is gated as before, body or not.
  it("leaves other hosts and other Connections alone", async () => {
    const limited = world([grantOf("conn-a")]);
    expect(
      await limited.send(bodyOf(toolCall("notes_write")), {
        host: "api.example.com",
      }),
    ).toBe("allow");
    const other = world([grantOf("conn-b", { templateId: "other" })]);
    expect(
      await other.send(
        { sent: false, declared: true },
        { connectionId: "conn-b" },
      ),
    ).toBe("allow");
  });
});

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

describe("a Connection that needs approval at the gate", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const asking = () => world([grantOf("conn-a", { mode: "needs-approval" })]);
  const named = { connectionId: "conn-a" };

  const payloadOf = (w: ReturnType<typeof world>) => {
    const payload = w.repo.rows[0]!.payload;
    if (payload.kind !== "mcp_tool_call") throw new Error("not a tool call");
    return payload;
  };

  // TEST_SCENARIO: the agent calls a write tool on a Connection that needs approval. One tool-call approval is filed with the Connection, the tool and the arguments, the in-session prompt goes to attached clients, and approve once sends the call on through the gate's own checks, where the egress rule allows the host.
  it("holds a write call and sends it on when approved", async () => {
    const w = asking();
    const inflight = w.send(
      bodyOf(toolCall("notes_write", 3, { query: "q" })),
      named,
    );
    await flushMicrotasks();

    expect(w.repo.rows).toHaveLength(1);
    const row = w.repo.rows[0]!;
    expect(row.type).toBe("mcp_tool_call");
    expect(row.payload).toMatchObject({
      kind: "mcp_tool_call",
      connectionId: "conn-a",
      connectionName: "conn-a-name",
      templateId: "notes",
      tool: "notes_write",
      arguments: { query: "q" },
      argumentsBytes: JSON.stringify({ query: "q" }).length,
    });
    expect(w.bus.publishes[0]!.channel).toBe("inject:agent-1");
    expect(w.bus.publishes[0]!.payload).toContain("notes_write on conn-a-name");

    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");
    expect(await inflight).toBe("allow");
  });

  // TEST_SCENARIO: an egress rule denies the MCP host while the tool's rule asks. The owner answers the tool, not the network rule, so the call is still refused by that rule: ask and approve reaches no further than an allowed tool on the same grant, and no second approval is filed.
  it("keeps an egress deny after the owner approves the call", async () => {
    const w = world([grantOf("conn-a", { mode: "needs-approval" })], {
      rule: {
        verdict: "deny",
        rule: { host: HOST, method: "POST", pathPattern: "/mcp" },
      },
    });
    const inflight = w.send(
      bodyOf(toolCall("notes_write", 3, { query: "q" })),
      named,
    );
    await flushMicrotasks();
    expect(w.repo.rows).toHaveLength(1);

    const row = w.repo.rows[0]!;
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");

    const decision = await inflight;
    expect(decision).toMatchObject({ verdict: "refuse", basis: "rule" });
    const body = typeof decision === "object" ? decision.response.body : "";
    expect(body).toContain(
      'Blocked by network rule "deny mcp.example.com, method POST, path /mcp"',
    );
    expect(w.repo.rows).toHaveLength(1);
  });

  // TEST_SCENARIO: no egress rule matches the MCP host while the tool's rule asks. The owner's approval answers the whole request, so the call goes out and no second approval is filed for the network.
  it("files no second approval for an approved call no rule matches", async () => {
    const w = world([grantOf("conn-a", { mode: "needs-approval" })], {
      rule: null,
    });
    const inflight = w.send(
      bodyOf(toolCall("notes_write", 3, { query: "q" })),
      named,
    );
    await flushMicrotasks();

    const row = w.repo.rows[0]!;
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");

    expect(await inflight).toBe("allow");
    expect(w.repo.rows).toHaveLength(1);
    expect(w.ruleReads).toEqual([HOST]);
  });

  // TEST_SCENARIO: reading needs no answer from anyone. On a Connection that needs approval, a call of a tool on the Template's read list passes at once with no approval, and a call of a write tool on the same Connection is held.
  it("passes a read call at once and holds a write call", async () => {
    const w = asking();
    expect(await w.send(bodyOf(toolCall("notes_read", 1)), named)).toBe(
      "allow",
    );
    expect(w.repo.inserts).toBe(0);
    void w.send(bodyOf(toolCall("notes_write", 2)), named);
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(1);
    expect(payloadOf(w).tool).toBe("notes_write");
  });

  // TEST_SCENARIO: the server adds a tool after the read list was written. Nobody decided that it only reads, so a Connection that needs approval holds its call like a write call.
  it("holds a tool the read list does not name", async () => {
    const w = asking();
    void w.send(bodyOf(toolCall("notes_purge")), named);
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(1);
    expect(payloadOf(w).tool).toBe("notes_purge");
  });

  // TEST_SCENARIO: a tool call is POSTed to a path with a `..` segment, which the server may read as another path than the one the approval would show. The gate denies it before it files an approval, as it denies such a path for every other request, so an approve once can never send it.
  it("denies a tool call on a path with a dot segment without filing an approval", async () => {
    const w = asking();
    expect(
      await w.send(bodyOf(toolCall("notes_write")), {
        ...named,
        path: "/mcp/../other",
      }),
    ).toBe("deny");
    expect(w.repo.inserts).toBe(0);
  });

  // TEST_SCENARIO: the owner revokes the grant while the call waits for an answer. The approval must not send it afterwards: no grant holds it any more, so the agent reads that instead of a silent send with the Connection's credential.
  it("does not release a call whose Connection was revoked while it waited", async () => {
    const w = asking();
    const inflight = w.send(bodyOf(toolCall("notes_write", 4)), named);
    await flushMicrotasks();
    const row = w.repo.rows[0]!;
    w.granted.length = 0;
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");
    const response = refusalOf(await inflight);
    expect(response.status).toBe(503);
    expect(response.body).toContain("does not hold a grant of");
  });

  // TEST_SCENARIO: the owner approves the call, and the grant is revoked while the egress rules are read. An allow rule on the host must not send the call: the check that the Connection is still held comes last, after the rule lookup.
  it("does not send an approved call whose Connection was revoked during the rule lookup", async () => {
    let revoke = () => {};
    const w = world([grantOf("conn-a", { mode: "needs-approval" })], {
      onRuleMatch: () => revoke(),
    });
    revoke = () => {
      w.granted.length = 0;
    };
    const inflight = w.send(bodyOf(toolCall("notes_write", 6)), named);
    await flushMicrotasks();
    const row = w.repo.rows[0]!;
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");
    const response = refusalOf(await inflight);
    expect(response.status).toBe(503);
    expect(response.body).toContain("does not hold a grant of");
  });

  // TEST_SCENARIO: the MCP host is one the platform allows without a rule, and the owner's approve once is claimed while the grant is still held. The owner revokes the grant right after the claim. The platform's own allow must not send a call that no grant holds: the check that the Connection is still held comes after the claim, before that branch answers.
  it("does not send an approved call whose Connection was revoked on a platform-allowed host", async () => {
    const w = world([grantOf("conn-a", { mode: "needs-approval" })], {
      platformAuthorities: [`${HOST}:443`],
    });
    const inflight = w.send(bodyOf(toolCall("notes_write", 7)), named);
    await flushMicrotasks();
    const row = w.repo.rows[0]!;
    const claim = w.repo.repo.consumeAllowOnce.bind(w.repo.repo);
    let claimed: string | null = null;
    w.repo.repo.consumeAllowOnce = async (target) => {
      const id = await claim(target);
      if ("id" in target) {
        claimed = id;
        w.granted.length = 0;
      }
      return id;
    };
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");
    const response = refusalOf(await inflight);
    expect(claimed).toBe(row.id);
    expect(response.status).toBe(503);
    expect(response.body).toContain("does not hold a grant of");
  });

  const UNDECIDED_TEXT = "could not decide this call's tool access just now";

  /* The world's own policy, which answers that it cannot decide while `policy.down` is set, as a sidecar that is down or holds old data does. */
  const sometimesUndecided = (grants: GrantedConnection[]) => {
    const policy = { down: false };
    const decided = fakeOpaDecisionsOf(
      () => ({ "agent-1": grants }),
      templateOf,
    );
    const decisions: ToolAccessDecisions = {
      decide: async (query) =>
        policy.down
          ? { kind: "undecided", reason: "the policy is down" }
          : decided.decide(query),
    };
    return { policy, decisions };
  };

  // TEST_SCENARIO: the owner approves a held call, and the policy cannot decide when the gate checks the call again before it uses the approval. That says nothing about the grant, so the agent reads the retry text, not that it holds no grant, and the approval is not used up: the same call, sent again once the policy answers, goes out with it.
  it("keeps the approval of a call the policy could not decide again", async () => {
    const grants = [grantOf("conn-a", { mode: "needs-approval" })];
    const { policy, decisions } = sometimesUndecided(grants);
    const w = world(grants, { decisions });
    const call = () => w.send(bodyOf(toolCall("notes_write", 21)), named);
    const inflight = call();
    await flushMicrotasks();
    const row = w.repo.rows[0]!;
    policy.down = true;
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");
    const response = refusalOf(await inflight);
    expect(response.body).toContain(UNDECIDED_TEXT);
    expect(response.body).toContain("Retry in a few seconds");
    expect(response.body).not.toContain("does not hold a grant of");
    expect(row.deliveredAt).toBeNull();

    policy.down = false;
    expect(await call()).toBe("allow");
    expect(row.deliveredAt).not.toBeNull();
    expect(w.repo.rows).toHaveLength(1);
  });

  // TEST_SCENARIO: the owner approves a held call, the gate uses the approval, and the policy cannot decide at the last check before the call goes out, after the egress rules were read. The call is not sent, so the approval it used is given back: the agent reads the retry text, and the same call, sent again, goes out with no second question to the owner.
  it("gives back the approval of a call the policy could not decide at the last check", async () => {
    const grants = [grantOf("conn-a", { mode: "needs-approval" })];
    const { policy, decisions } = sometimesUndecided(grants);
    let afterTheClaim = () => {};
    const w = world(grants, { decisions, onRuleMatch: () => afterTheClaim() });
    const call = () => w.send(bodyOf(toolCall("notes_write", 22)), named);
    const inflight = call();
    await flushMicrotasks();
    const row = w.repo.rows[0]!;
    afterTheClaim = () => {
      expect(row.deliveredAt).not.toBeNull();
      policy.down = true;
    };
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");
    const response = refusalOf(await inflight);
    expect(response.body).toContain(UNDECIDED_TEXT);
    expect(response.body).not.toContain("does not hold a grant of");
    expect(row.deliveredAt).toBeNull();

    afterTheClaim = () => {};
    policy.down = false;
    expect(await call()).toBe("allow");
    expect(row.deliveredAt).not.toBeNull();
    expect(w.repo.rows).toHaveLength(1);
  });

  // TEST_SCENARIO: a request with an allowed tool call waits as a network approval, since no egress rule matches its host. The owner approves it, the gate claims the approval, and the policy cannot decide at the last check. The request is not sent, the agent reads the retry text, and the approval is given back, so the same request, sent again, goes out with it.
  it("gives back the approval of a held network request the policy could not decide at the last check", async () => {
    const grants = [grantOf("conn-a")];
    const { policy, decisions } = sometimesUndecided(grants);
    const w = world(grants, { decisions, rule: null });
    const call = () => w.send(bodyOf(toolCall("notes_search", 23)), named);
    const inflight = call();
    await flushMicrotasks();
    const row = w.repo.rows[0]!;
    expect(row.type).toBe("ext_authz");
    const claim = w.repo.repo.consumeAllowOnce.bind(w.repo.repo);
    w.repo.repo.consumeAllowOnce = async (target) => {
      const id = await claim(target);
      if ("id" in target) policy.down = true;
      return id;
    };
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");
    const response = refusalOf(await inflight);
    expect(response.body).toContain(UNDECIDED_TEXT);
    expect(response.body).not.toContain("does not hold a grant of");
    expect(row.deliveredAt).toBeNull();

    policy.down = false;
    expect(await call()).toBe("allow");
    expect(row.deliveredAt).not.toBeNull();
    expect(w.repo.rows).toHaveLength(1);
  });

  // TEST_SCENARIO: the request names one Connection and the tool's rule came from another Agent's grant of a Connection on the same host. The owner revokes only the Connection the rule came from while the call waited. The check that every named Connection is still held has to cover both, so the call is refused.
  it("does not send an approved call whose holding Connection alone was revoked", async () => {
    let revoke = () => {};
    const w = world(
      [
        grantOf("conn-a", { mode: "needs-approval" }),
        grantOf("conn-other", { host: OTHER_HOST }),
      ],
      { onRuleMatch: () => revoke() },
    );
    revoke = () => {
      w.granted.splice(
        0,
        w.granted.length,
        w.granted.find((grant) => grant.connection.id === "conn-other")!,
      );
    };
    const inflight = w.send(bodyOf(toolCall("notes_write", 8)), {
      connectionId: "conn-other",
    });
    await flushMicrotasks();
    const row = w.repo.rows[0]!;
    expect(row.payload).toMatchObject({ connectionId: "conn-a" });
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");
    const response = refusalOf(await inflight);
    expect(response.status).toBe(503);
    expect(response.body).toContain("does not hold a grant of");
  });

  // TEST_SCENARIO: the request names one Connection and the tool's rule came from another Agent's grant of a Connection on the same host. The owner revokes only the Connection the request names while the call waited. The check that every named Connection is still held has to cover that one too, so the call is refused.
  it("does not send an approved call whose addressed Connection alone was revoked", async () => {
    let revoke = () => {};
    const w = world(
      [
        grantOf("conn-a", { mode: "needs-approval" }),
        grantOf("conn-other", { host: OTHER_HOST }),
      ],
      { onRuleMatch: () => revoke() },
    );
    revoke = () => {
      w.granted.splice(
        0,
        w.granted.length,
        w.granted.find((grant) => grant.connection.id === "conn-a")!,
      );
    };
    const inflight = w.send(bodyOf(toolCall("notes_write", 9)), {
      connectionId: "conn-other",
    });
    await flushMicrotasks();
    const row = w.repo.rows[0]!;
    expect(row.payload).toMatchObject({ connectionId: "conn-a" });
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");
    const response = refusalOf(await inflight);
    expect(response.status).toBe(503);
    expect(response.body).toContain("does not hold a grant of");
  });

  // TEST_SCENARIO: two calls share the rule's Connection, the tool and its arguments, and each names a different Connection of its own. The owner revokes one addressed Connection while they wait, then approves one call. The waiter that lost a grant must not use up that answer: the one that kept its grants is sent.
  it("leaves a shared tool-call answer to the waiter whose Connections are still held", async () => {
    const w = world(
      [
        grantOf("conn-a", { mode: "needs-approval" }),
        grantOf("conn-addr-1", { host: OTHER_HOST, mode: "allow-all" }),
        grantOf("conn-addr-2", { host: OTHER_HOST, mode: "allow-all" }),
      ],
      { rule: null },
    );
    const revoked = w.send(
      bodyOf(toolCall("notes_write", 11, { query: "q" })),
      { connectionId: "conn-addr-1" },
    );
    await flushMicrotasks();
    const kept = w.send(bodyOf(toolCall("notes_write", 12, { query: "q" })), {
      connectionId: "conn-addr-2",
    });
    await flushMicrotasks();
    expect(w.repo.rows).toHaveLength(1);
    w.granted.splice(
      0,
      w.granted.length,
      w.granted.find((grant) => grant.connection.id === "conn-a")!,
      w.granted.find((grant) => grant.connection.id === "conn-addr-2")!,
    );
    const row = w.repo.rows[0]!;
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");
    expect(await kept).toBe("allow");
    expect(refusalOf(await revoked).body).toContain("does not hold a grant of");
  });

  // TEST_SCENARIO: two requests wait on one answer, and the owner revokes one of the Connections they name while they wait. The answer is shared by the requests' shape, not by Connection, so the refused request must leave it to the one that can still use it.
  it("leaves the shared answer to the waiter whose Connection is still held", async () => {
    const w = world(
      [
        grantOf("conn-a", { mode: "needs-approval" }),
        grantOf("conn-b", { mode: "needs-approval" }),
      ],
      { rule: null },
    );
    const refused = w.send(undefined, {
      connectionId: "conn-a",
      host: OTHER_HOST,
      method: "GET",
    });
    await flushMicrotasks();
    const sent = w.send(undefined, {
      connectionId: "conn-b",
      host: OTHER_HOST,
      method: "GET",
    });
    await flushMicrotasks();
    expect(w.repo.rows).toHaveLength(1);
    w.granted.splice(
      0,
      w.granted.length,
      w.granted.find((grant) => grant.connection.id === "conn-b")!,
    );
    const row = w.repo.rows[0]!;
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");
    expect(await sent).toBe("allow");
    const response = refusalOf(await refused);
    expect(response.status).toBe(503);
    expect(response.body).toContain("does not hold a grant of");
  });

  // TEST_SCENARIO: the tool's rule comes from one Connection's grant and the request names another. No egress rule matches, so the request waits as a network approval, and the owner revokes the Connection whose grant allowed the tool while it waits. The release must check that Connection too, so the request is refused.
  it("does not release a held network request whose rule's Connection was revoked", async () => {
    const w = world(
      [
        grantOf("conn-rule"),
        grantOf("conn-addr", { host: OTHER_HOST, mode: "allow-all" }),
      ],
      { rule: null },
    );
    const inflight = w.send(bodyOf(toolCall("notes_search", 13)), {
      connectionId: "conn-addr",
    });
    await flushMicrotasks();
    const row = w.repo.rows[0]!;
    expect(row.type).toBe("ext_authz");
    w.granted.splice(
      0,
      w.granted.length,
      w.granted.find((grant) => grant.connection.id === "conn-addr")!,
    );
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");
    const response = refusalOf(await inflight);
    expect(response.status).toBe(503);
    expect(response.body).toContain("does not hold a grant of");
  });

  // TEST_SCENARIO: a held network request names its Connection, and the write that claims the owner's approve once lands after the grant was revoked. The claim itself must not send the request: the check that the Connection is still held follows it.
  it("does not send a held request whose Connection was revoked during the allow once claim", async () => {
    const w = world([grantOf("conn-a", { mode: "needs-approval" })], {
      rule: null,
    });
    const inflight = w.send(undefined, {
      connectionId: "conn-a",
      host: OTHER_HOST,
      method: "GET",
    });
    await flushMicrotasks();
    const row = w.repo.rows[0]!;
    w.repo.repo.consumeAllowOnce = async (target) => {
      w.granted.length = 0;
      return "id" in target ? target.id : null;
    };
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");
    const response = refusalOf(await inflight);
    expect(response.status).toBe(503);
    expect(response.body).toContain("does not hold a grant of");
  });

  // TEST_SCENARIO: a request sent again after the owner allows it once names its Connection, and the write that claims that approve once lands after the grant was revoked. The claim must not send the request on.
  it("does not send a retried request whose Connection was revoked during the allow once claim", async () => {
    const w = world([grantOf("conn-a", { mode: "needs-approval" })], {
      rule: null,
    });
    w.repo.setInitial({
      id: "answered-once",
      type: "ext_authz",
      agentId: "agent-1",
      ownerSub: "user-1",
      sessionId: null,
      payload: {
        kind: "ext_authz",
        host: OTHER_HOST,
        method: "GET",
        path: "/mcp",
      },
      createdAt: new Date(0),
      expiresAt: new Date(Date.now() + 1_800_000),
      resolvedAt: new Date(),
      verdict: "allow_once",
      decidedBy: "user-1",
      status: "resolved",
      deliveredAt: null,
    });
    w.repo.repo.consumeAllowOnce = async () => {
      w.granted.length = 0;
      return "answered-once";
    };
    const response = refusalOf(
      await w.send(undefined, {
        connectionId: "conn-a",
        host: OTHER_HOST,
        method: "GET",
      }),
    );
    expect(response.status).toBe(503);
    expect(response.body).toContain("does not hold a grant of");
  });

  // TEST_SCENARIO: the same happens to a call the gateway sent without addressing it, so the hold itself names the Connection. A revoke while it waits must refuse it too.
  it("does not release a call that named its Connection only by its host", async () => {
    const w = asking();
    const inflight = w.send(bodyOf(toolCall("notes_write", 5)));
    await flushMicrotasks();
    const row = w.repo.rows[0]!;
    w.granted.length = 0;
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");
    const response = refusalOf(await inflight);
    expect(response.status).toBe(503);
    expect(response.body).toContain("does not hold a grant of");
  });

  // TEST_SCENARIO: the owner denies the call. The agent gets a JSON-RPC error for the call's id on a successful HTTP reply, marked as the platform's refusal, so it can say why and its session goes on.
  it("answers a denied call with an error the agent can read", async () => {
    const w = asking();
    const inflight = w.send(bodyOf(toolCall("notes_write", 4)), named);
    await flushMicrotasks();
    const row = w.repo.rows[0]!;
    w.repo.resolve(row.id, "deny");
    w.bus.fire(`approval:${row.id}`, "");

    const response = refusalOf(await inflight);
    expect(response.status).toBe(200);
    expect(response.headers["x-platform-refusal"]).toBe(
      "connection-tool-access",
    );
    const answer = JSON.parse(response.body);
    expect(answer).toMatchObject({ jsonrpc: "2.0", id: 4 });
    expect(answer.error.message).toContain("the owner denied this call");
  });

  // TEST_SCENARIO: nobody answers within the hold window. The call is not made, and the error says so.
  it("refuses a call nobody answered in time", async () => {
    const w = asking();
    const inflight = w.send(bodyOf(toolCall("notes_write")), named);
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(30_000);
    const answer = JSON.parse(refusalOf(await inflight).body);
    expect(answer.error.message).toContain("nobody answered within 30 seconds");
    expect(w.repo.rows[0]!.status).toBe("expired");
  });

  // TEST_SCENARIO: the client sends the same call again while the first waits, with another JSON-RPC id and its arguments' keys in another order. It joins the same approval. A call with other arguments is another call, so it files its own.
  it("joins the same call and files another call apart", async () => {
    const w = asking();
    void w.send(bodyOf(toolCall("notes_write", 1, { a: 1, b: 2 })), named);
    await flushMicrotasks();
    void w.send(bodyOf(toolCall("notes_write", 2, { b: 2, a: 1 })), named);
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(1);

    void w.send(bodyOf(toolCall("notes_write", 3, { a: 1, b: 3 })), named);
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(2);
  });

  const approveOnce = (w: ReturnType<typeof world>, id: string) => {
    w.repo.resolve(id, "allow_once");
    w.bus.fire(`approval:${id}`, "");
  };

  const abandoned = async (w: ReturnType<typeof world>) => {
    const client = new AbortController();
    const inflight = w.send(bodyOf(toolCall("notes_write", 1, { a: 1 })), {
      ...named,
      signal: client.signal,
    });
    await flushMicrotasks();
    client.abort();
    expect(await inflight).toBe("deny");
    return w.repo.rows[0]!;
  };

  // TEST_SCENARIO: the client gives up on a held call before the owner answers and closes its request. The wait stops at once, the approval stays pending for the owner, and the same call sent again joins it rather than filing another.
  it("leaves the approval pending when the client goes away, and a retry joins it", async () => {
    const w = asking();
    const row = await abandoned(w);
    expect(row.status).toBe("pending");
    expect(w.repo.expirePendingCalls).toEqual([]);

    const retry = w.send(bodyOf(toolCall("notes_write", 2, { a: 1 })), named);
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(1);
    approveOnce(w, row.id);
    expect(await retry).toBe("allow");
  });

  // TEST_SCENARIO: the owner approves once while no request waits, because the client gave up. The next identical call is made at once, and the call after it files a new approval, since one approve once makes one call.
  it("makes the next identical call with an approve once nobody waited for, and only that one", async () => {
    const w = asking();
    const row = await abandoned(w);
    approveOnce(w, row.id);

    expect(
      await w.send(bodyOf(toolCall("notes_write", 2, { a: 1 })), named),
    ).toBe("allow");
    expect(w.repo.inserts).toBe(1);

    void w.send(bodyOf(toolCall("notes_write", 3, { a: 1 })), named);
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(2);
  });

  // TEST_SCENARIO: an approve once lasts only until the hold window ends. An identical call sent after that files a new approval instead of using the old one.
  it("files a new approval for a retry after the hold window", async () => {
    const w = asking();
    const row = await abandoned(w);
    approveOnce(w, row.id);
    await vi.advanceTimersByTimeAsync(30_000);

    void w.send(bodyOf(toolCall("notes_write", 2, { a: 1 })), named);
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(2);
  });

  // TEST_SCENARIO: two identical calls arrive at the same time after one approve once that no request waited for. Exactly one of them is made; the other is held as a new approval.
  it("makes exactly one of two identical calls racing on one approve once", async () => {
    const w = asking();
    const row = await abandoned(w);
    approveOnce(w, row.id);

    const outcomes: unknown[] = [];
    for (const id of [2, 3])
      void w
        .send(bodyOf(toolCall("notes_write", id, { a: 1 })), named)
        .then((d) => outcomes.push(d));
    await flushMicrotasks();
    expect(outcomes).toEqual(["allow"]);
    expect(w.repo.inserts).toBe(2);
  });

  // TEST_SCENARIO: approve once releases a held call, and an identical request waits on the same approval. The released call uses the approval up, so only one of the two is made, the other gets an error that says why, and an identical retry right after files a new approval.
  it("uses up the approval with the call it releases", async () => {
    const w = asking();
    const first = w.send(bodyOf(toolCall("notes_write", 1, { a: 1 })), named);
    await flushMicrotasks();
    const twin = w.send(bodyOf(toolCall("notes_write", 2, { a: 1 })), named);
    await flushMicrotasks();
    approveOnce(w, w.repo.rows[0]!.id);

    const decisions = await Promise.all([first, twin]);
    expect(decisions.filter((d) => d === "allow")).toHaveLength(1);
    const refused = decisions.find((d) => d !== "allow")!;
    const answer = JSON.parse(refusalOf(refused).body);
    expect(answer.error.message).toContain("was made with that approval");

    void w.send(bodyOf(toolCall("notes_write", 3, { a: 1 })), named);
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(2);
  });

  // TEST_SCENARIO: an approval the client gave up on stays pending, but nobody can approve it once its hold window ends. A call sent again near the end of the window joins it and waits only until the window ends, not a whole new window; a call sent after the window files a new approval.
  it("joins an approval only within its window, and waits only until it ends", async () => {
    const w = asking();
    await abandoned(w);
    await vi.advanceTimersByTimeAsync(29_000);
    const late = w.send(bodyOf(toolCall("notes_write", 2, { a: 1 })), named);
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    const answer = JSON.parse(refusalOf(await late).body);
    expect(answer.error.message).toContain("nobody answered");

    const other = asking();
    await abandoned(other);
    await vi.advanceTimersByTimeAsync(30_000);
    void other.send(bodyOf(toolCall("notes_write", 2, { a: 1 })), named);
    await flushMicrotasks();
    expect(other.repo.inserts).toBe(2);
  });

  // TEST_SCENARIO: the Template can name the call's target, such as the Slack conversation a post goes to. The new approval stores that name, so the person who answers sees it and not a raw id. The same call sent again joins the approval as it is and asks for no second name.
  it("names the target on a new approval and asks once", async () => {
    const asked: unknown[] = [];
    const w = world([grantOf("conn-a", { mode: "needs-approval" })], {
      labels: {
        targetLabel: async (call) => {
          asked.push(call);
          return "#general";
        },
      },
    });
    void w.send(bodyOf(toolCall("notes_write", 1, { a: 1 })), named);
    await flushMicrotasks();
    void w.send(bodyOf(toolCall("notes_write", 2, { a: 1 })), named);
    await flushMicrotasks();

    expect(w.repo.inserts).toBe(1);
    expect(payloadOf(w).targetLabel).toBe("#general");
    expect(asked).toEqual([
      {
        connectionId: "conn-a",
        templateId: "notes",
        tool: "notes_write",
        arguments: { a: 1 },
      },
    ]);
  });

  // TEST_SCENARIO: the name comes from the Template's server, so the approval keeps at most 200 characters of it.
  it("cuts a long target name", async () => {
    const w = world([grantOf("conn-a", { mode: "needs-approval" })], {
      labels: { targetLabel: async () => "n".repeat(500) },
    });
    void w.send(bodyOf(toolCall("notes_write")), named);
    await flushMicrotasks();
    expect(payloadOf(w).targetLabel).toBe("n".repeat(200));
  });

  // TEST_SCENARIO: the lookup of the name fails. The name only helps the person who answers, so the approval is filed without one and the call is held as usual.
  it("files the approval without a name when the lookup fails", async () => {
    const w = world([grantOf("conn-a", { mode: "needs-approval" })], {
      labels: {
        targetLabel: async () => {
          throw new Error("slack is down");
        },
      },
    });
    void w.send(bodyOf(toolCall("notes_write")), named);
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(1);
    expect(payloadOf(w)).not.toHaveProperty("targetLabel");
    expect(w.bus.publishes).toHaveLength(1);
  });

  // TEST_SCENARIO: the lookup of the name hangs. The hold waits for it at most two seconds, then stops the lookup and files the approval without a name, so a slow server never keeps the owner from being asked.
  it("files the approval without a name when the lookup is slow", async () => {
    let lookup: AbortSignal | undefined;
    const w = world([grantOf("conn-a", { mode: "needs-approval" })], {
      labels: {
        targetLabel: (_call, signal) => {
          lookup = signal;
          return new Promise(() => {});
        },
      },
    });
    void w.send(bodyOf(toolCall("notes_write")), named);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(w.repo.inserts).toBe(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(w.repo.inserts).toBe(1);
    expect(payloadOf(w)).not.toHaveProperty("targetLabel");
    expect(lookup?.aborted).toBe(true);
  });

  // TEST_SCENARIO: the arguments are larger than the approval keeps. The payload keeps only the first part of their JSON, as text, and says how large the whole arguments are.
  it("cuts arguments over 64 KiB", async () => {
    const w = asking();
    const text = "x".repeat(70 * 1024);
    void w.send(bodyOf(toolCall("notes_write", 1, { text })), named);
    await flushMicrotasks();
    const payload = w.repo.rows[0]!.payload;
    if (payload.kind !== "mcp_tool_call") throw new Error("not a tool call");
    const whole = JSON.stringify({ text }).length;
    expect(payload.argumentsBytes).toBe(whole);
    expect(payload.arguments).toBe(
      JSON.stringify({ text }).slice(0, 64 * 1024),
    );
  });

  // TEST_SCENARIO: a channel turn with nobody attached cannot get an answer in time. The call is refused at once with an error that says it waits for the owner, the approval stays for the owner, and no in-session prompt is sent.
  it("refuses a call in an unattended channel turn and files the approval", async () => {
    const w = world([grantOf("conn-a", { mode: "needs-approval" })], {
      channelTurn: true,
    });
    const answer = JSON.parse(
      refusalOf(await w.send(bodyOf(toolCall("notes_write", 9)), named)).body,
    );
    expect(answer).toMatchObject({ id: 9 });
    expect(answer.error.message).toContain("was not made");
    expect(answer.error.message).toContain("The owner was asked");
    expect(w.repo.inserts).toBe(1);
    expect(w.repo.rows[0]!.status).toBe("pending");
    expect(w.bus.publishes).toHaveLength(0);
  });

  // TEST_SCENARIO: one POST carries several messages and one calls a write tool. One approval answers one call, so nothing is held or sent: every request of the batch gets an error that asks for the calls one by one.
  it("refuses a batch with a tool call, one error per request id", async () => {
    const w = asking();
    const response = refusalOf(
      await w.send(
        bodyOf([
          { jsonrpc: "2.0", id: 1, method: "tools/list" },
          toolCall("notes_write", 2),
          { jsonrpc: "2.0", method: "notifications/initialized" },
        ]),
        named,
      ),
    );
    const answers = JSON.parse(response.body);
    expect(answers.map((a: { id: number }) => a.id)).toEqual([1, 2]);
    expect(answers[0].error.message).toContain("one call at a time");
    expect(w.repo.inserts).toBe(0);
  });

  // TEST_SCENARIO: one POST carries several messages, and every tool it calls is a read tool. Nothing needs an answer, so the whole batch passes with no approval.
  it("passes a batch whose tool calls all read", async () => {
    const w = asking();
    expect(
      await w.send(
        bodyOf([
          { jsonrpc: "2.0", id: 1, method: "tools/list" },
          toolCall("notes_search", 2),
          toolCall("notes_read", 3),
        ]),
        named,
      ),
    ).toBe("allow");
    expect(w.repo.inserts).toBe(0);
  });

  // TEST_SCENARIO: requests that call no tool, such as listing the tools, pass without an approval.
  it("passes a request that calls no tool", async () => {
    const w = asking();
    expect(
      await w.send(
        bodyOf({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        named,
      ),
    ).toBe("allow");
    expect(w.repo.inserts).toBe(0);
  });
});

describe("tool access on the grant at the gate", () => {
  const named = { connectionId: "conn-a" };
  const write = bodyOf(toolCall("notes_write"));

  // TEST_SCENARIO: two Agents hold the same Connection, and the owner blocked writes for one of them only. Each Agent's call is decided by its own grant, so one write is refused and the other passes.
  it("answers each Agent from its own grant", async () => {
    const { send } = world(
      [
        grantOf("conn-a", {
          access: { read: "allow", write: "block", overrides: {} },
        }),
      ],
      {
        otherAgents: {
          "agent-2": [
            grantOf("conn-a", {
              access: { read: "allow", write: "allow", overrides: {} },
            }),
          ],
        },
      },
    );
    refusalOf(await send(write, named));
    expect(await send(write, { ...named, agentId: "agent-2" })).toBe("allow");
  });

  // TEST_SCENARIO: the grant stores access of its own. It wins over the Connection's mode in both directions: a read-only Connection lets a write pass for a grant that allows all, and a Connection that allows all refuses a write for a grant that blocks writes.
  it("reads the grant's own access over the Connection's mode", async () => {
    const open = world([
      grantOf("conn-a", {
        mode: "read-only",
        access: { read: "allow", write: "allow", overrides: {} },
      }),
    ]);
    expect(await open.send(write, named)).toBe("allow");
    const closed = world([
      grantOf("conn-a", {
        mode: "allow-all",
        access: { read: "allow", write: "block", overrides: {} },
      }),
    ]);
    refusalOf(await closed.send(write, named));
  });

  // TEST_SCENARIO: the owner blocks writes but lets one write tool through, and allows reads but blocks one read tool. An override beats the rule of its group in both directions.
  it("lets an override beat its group in both directions", async () => {
    const { send } = world([
      grantOf("conn-a", {
        access: {
          read: "allow",
          write: "block",
          overrides: { notes_write: "allow", notes_search: "block" },
        },
      }),
    ]);
    expect(await send(write, named)).toBe("allow");
    expect(await send(bodyOf(toolCall("notes_read")), named)).toBe("allow");
    const response = refusalOf(
      await send(bodyOf(toolCall("notes_search")), named),
    );
    expect(JSON.parse(response.body).error.message).toContain(
      'the tool "notes_search" is blocked for this agent',
    );
    refusalOf(await send(bodyOf(toolCall("notes_purge")), named));
  });

  // TEST_SCENARIO: the owner allows every tool but asks for one read tool. A call of that tool is held as a tool-call approval, while a write passes at once.
  it("holds a read tool whose override asks", async () => {
    const { send, repo } = world([
      grantOf("conn-a", {
        access: {
          read: "allow",
          write: "allow",
          overrides: { notes_read: "ask" },
        },
      }),
    ]);
    expect(await send(write, named)).toBe("allow");
    void send(bodyOf(toolCall("notes_read")), named);
    await flushMicrotasks();
    expect(repo.inserts).toBe(1);
  });

  // TEST_SCENARIO: the server adds a tool after the list was read. Nobody decided that it only reads, so it takes the rule of every other tool: it passes where writes are allowed, and is held where writes ask.
  it("gives a tool the list does not name the rule of the other tools", async () => {
    const allowing = world([
      grantOf("conn-a", {
        access: { read: "block", write: "allow", overrides: {} },
      }),
    ]);
    expect(await allowing.send(bodyOf(toolCall("notes_purge")), named)).toBe(
      "allow",
    );
    const asking = world([
      grantOf("conn-a", {
        access: { read: "allow", write: "ask", overrides: {} },
      }),
    ]);
    void asking.send(bodyOf(toolCall("notes_purge")), named);
    await flushMicrotasks();
    expect(asking.repo.inserts).toBe(1);
  });

  // TEST_SCENARIO: a request names no Connection, and the Agent holds two Connections on the host. Each tool gets the strictest rule of the two grants: a tool one grant blocks is refused and names that Connection, a tool one grant asks for is held on that Connection, and a tool both allow passes.
  it("gives each tool of an unnamed request the strictest rule on the host", async () => {
    const { send, repo } = world([
      grantOf("conn-a", {
        access: {
          read: "allow",
          write: "allow",
          overrides: { notes_write: "block" },
        },
      }),
      grantOf("conn-b", {
        access: { read: "allow", write: "ask", overrides: {} },
      }),
    ]);
    const unnamed = { connectionId: null };
    const response = refusalOf(await send(write, unnamed));
    expect(JSON.parse(response.body).error.message).toContain(
      'Connection "conn-a-name"',
    );
    expect(await send(bodyOf(toolCall("notes_read")), unnamed)).toBe("allow");
    void send(bodyOf(toolCall("notes_purge")), unnamed);
    await flushMicrotasks();
    expect(repo.inserts).toBe(1);
    const payload = repo.rows[0]!.payload;
    if (payload.kind !== "mcp_tool_call") throw new Error("not a tool call");
    expect(payload.connectionId).toBe("conn-b");
  });

  // TEST_SCENARIO: one POST carries a call the grant allows and a call it blocks. No part of the body is sent, and the error lists only the blocked tool.
  it("refuses a batch for its blocked call only", async () => {
    const { send } = world([
      grantOf("conn-a", {
        access: {
          read: "allow",
          write: "allow",
          overrides: { notes_purge: "block" },
        },
      }),
    ]);
    const response = refusalOf(
      await send(
        bodyOf([toolCall("notes_write", 1), toolCall("notes_purge", 2)]),
        named,
      ),
    );
    const [first] = JSON.parse(response.body);
    expect(first.error.message).toContain('the tool "notes_purge" is blocked');
    expect(first.error.message).not.toContain('"notes_write"');
  });

  // TEST_SCENARIO: the Agent's grant allows every tool on a read-only Connection, so nothing limits it. A request with no server name passes, as for a Connection that allows all, while a grant that limits anything asks for the retry.
  it("asks for no retry when no grant limits a tool", async () => {
    const elsewhere = { host: "api.example.com", tlsHost: null };
    const open = world([
      grantOf("conn-a", {
        access: { read: "allow", write: "allow", overrides: {} },
      }),
    ]);
    expect(await open.send(write, elsewhere)).toBe("allow");
    const limited = world([
      grantOf("conn-a", {
        mode: "allow-all",
        access: {
          read: "allow",
          write: "allow",
          overrides: { notes_write: "ask" },
        },
      }),
    ]);
    expect(refusalOf(await limited.send(write, elsewhere)).status).toBe(503);
  });
});

describe("operations within a tool at the gate", () => {
  const named = { connectionId: "conn-a" };
  const issueWrite = (args: Record<string, unknown>, id: number = 1) =>
    toolCall("issue_write", id, { owner: "o", repo: "r", ...args });
  const close = issueWrite({
    method: "update",
    issue_number: 7,
    state: "closed",
  });
  const relabel = issueWrite({
    method: "update",
    issue_number: 7,
    labels: ["bug"],
  });
  const closing = (labels: Record<string, unknown> = {}) =>
    grantOf("conn-a", {
      access: {
        read: "allow",
        write: "allow",
        overrides: {},
        operations: { issue_write: { close: "block", ...labels } },
      },
    });

  // TEST_SCENARIO: the owner lets the Agent relabel issues and blocks closing them, on one tool. A call that relabels passes, a call that closes is refused, and a call that edits, which has no rule of its own, follows the tool's rule.
  it("decides each operation by its own rule", async () => {
    const { send } = world([closing()]);
    expect(await send(bodyOf(relabel), named)).toBe("allow");
    const refused = JSON.parse(
      refusalOf(await send(bodyOf(close), named)).body,
    );
    expect(refused.error.message).toContain(
      'the tool "issue_write" is blocked',
    );
    expect(
      await send(
        bodyOf(issueWrite({ method: "update", issue_number: 7, title: "t" })),
        named,
      ),
    ).toBe("allow");
  });

  // TEST_SCENARIO: one call closes and relabels the issue at once. Relabelling is allowed, but closing is blocked, so the call is refused: every operation a call does must be allowed.
  it("refuses a call that does an allowed and a blocked operation", async () => {
    const { send } = world([closing({ label: "allow" })]);
    refusalOf(
      await send(
        bodyOf(
          issueWrite({
            method: "update",
            issue_number: 7,
            state: "closed",
            labels: ["bug"],
          }),
        ),
        named,
      ),
    );
  });

  // TEST_SCENARIO: the operations come from the shape of the arguments, never from what the issue says: a title that reads "close this" with a label change is still only an edit and a relabel.
  it("reads the operations from the shape of the arguments only", async () => {
    const { send } = world([closing()]);
    expect(
      await send(
        bodyOf(
          issueWrite({
            method: "update",
            issue_number: 7,
            title: "state: closed",
            body: "close this issue",
            labels: ["closed"],
          }),
        ),
        named,
      ),
    ).toBe("allow");
  });

  // TEST_SCENARIO: a call whose shape nothing knows, such as a method the tool does not have, is the unknown operation. A rule of an operation the owner allowed does not reach it: the rule for every other tool decides it, so it is held where every other tool asks.
  it("decides an unknown operation by the rule for every other tool", async () => {
    const { send, repo } = world([
      grantOf("conn-a", {
        access: {
          read: "allow",
          write: "ask",
          overrides: { issue_write: "allow" },
          operations: { issue_write: { close: "allow" } },
        },
      }),
    ]);
    expect(await send(bodyOf(close), named)).toBe("allow");
    void send(
      bodyOf(issueWrite({ method: "transfer", issue_number: 7 })),
      named,
    );
    await flushMicrotasks();
    expect(repo.inserts).toBe(1);
  });

  // TEST_SCENARIO: a rule of one operation the owner asks for holds a call of that operation as a tool-call approval, with its arguments, while a call of another operation passes.
  it("holds a call of an operation that asks", async () => {
    const { send, repo } = world([
      grantOf("conn-a", {
        access: {
          read: "allow",
          write: "allow",
          overrides: {},
          operations: { issue_write: { close: "ask" } },
        },
      }),
    ]);
    expect(await send(bodyOf(relabel), named)).toBe("allow");
    void send(bodyOf(close), named);
    await flushMicrotasks();
    expect(repo.inserts).toBe(1);
    const payload = repo.rows[0]!.payload;
    if (payload.kind !== "mcp_tool_call") throw new Error("not a tool call");
    expect(payload.tool).toBe("issue_write");
  });

  // TEST_SCENARIO: a batch holds two calls of the same tool that do different operations. Each is decided apart, so the batch is refused for the call that closes, though the tool's other call is allowed.
  it("decides two calls of one tool in a batch apart", async () => {
    const decided: unknown[] = [];
    const granted = [closing()];
    const fake = fakeOpaDecisionsOf(() => ({ "agent-1": granted }), templateOf);
    const { send } = world(granted, {
      decisions: {
        decide: (query) => {
          decided.push(query.operations);
          return fake.decide(query);
        },
      },
    });
    refusalOf(
      await send(
        bodyOf([
          issueWrite({ method: "update", issue_number: 7, labels: [] }, 1),
          issueWrite({ method: "update", issue_number: 7, state: "closed" }, 2),
        ]),
        named,
      ),
    );
    expect(decided).toEqual([["label"], ["close"]]);
  });
});

describe("the tool-access policy in a real OPA at the gate", () => {
  const named = { connectionId: "conn-a" };
  let opa: RunningOpa;
  beforeAll(async () => {
    opa = await startOpa();
  });
  afterAll(async () => {
    await opa.stop();
  });

  const realDecisions = (granted: GrantedConnection[]) =>
    opaDecisionsOf(opa, () =>
      toolAccessDataOfGrants({ "agent-1": granted }, templateOf),
    );

  function undecidedRefusal(
    decision: Awaited<ReturnType<ReturnType<typeof world>["send"]>>,
  ) {
    const response = refusalOf(decision);
    expect(response.status).toBe(200);
    const answer = JSON.parse(response.body);
    expect(answer).toMatchObject({ jsonrpc: "2.0", id: 1 });
    expect(answer.error.message).toContain(
      "could not decide this call's tool access",
    );
    expect(answer.error.message).toContain("Retry in a few seconds");
    return answer;
  }

  // TEST_SCENARIO: the chart's own policy decides from the rows the api-server pushes. On a read-only Connection a read tool goes on to the egress rules, a write tool is refused as blocked, and on a Connection that needs approval a write tool is held as a tool-call approval, as before the decision moved to OPA.
  it("allows, blocks and holds as the rules say", async () => {
    const readOnly = [grantOf("conn-a")];
    const reading = world(readOnly, { decisions: realDecisions(readOnly) });
    expect(await reading.send(bodyOf(toolCall("notes_search")), named)).toBe(
      "allow",
    );
    expect(reading.ruleReads).toEqual([HOST]);
    const blocked = JSON.parse(
      refusalOf(await reading.send(bodyOf(toolCall("notes_write")), named))
        .body,
    );
    expect(blocked.error.message).toContain(
      'the tool "notes_write" is blocked for this agent on the Connection "conn-a-name"',
    );

    const asking = [grantOf("conn-a", { mode: "needs-approval" })];
    const held = world(asking, { decisions: realDecisions(asking) });
    const inflight = held.send(bodyOf(toolCall("notes_write")), named);
    await vi.waitFor(() => expect(held.repo.inserts).toBe(1));
    const row = held.repo.rows[0]!;
    expect(row.payload).toMatchObject({
      kind: "mcp_tool_call",
      connectionId: "conn-a",
      tool: "notes_write",
    });
    held.repo.resolve(row.id, "allow_once");
    held.bus.fire(`approval:${row.id}`, "");
    expect(await inflight).toBe("allow");
  });

  // TEST_SCENARIO: the chart's own policy decides each operation of a call. With closing blocked and relabelling allowed on one tool, a relabel passes, a close is refused, and a call that does both is refused.
  it("decides each operation of a call", async () => {
    const granted = [
      grantOf("conn-a", {
        access: {
          read: "allow",
          write: "ask",
          overrides: {},
          operations: { issue_write: { close: "block", label: "allow" } },
        },
      }),
    ];
    const { send } = world(granted, { decisions: realDecisions(granted) });
    const update = (args: Record<string, unknown>) =>
      bodyOf(
        toolCall("issue_write", 1, {
          method: "update",
          issue_number: 7,
          ...args,
        }),
      );
    expect(await send(update({ labels: ["bug"] }), named)).toBe("allow");
    refusalOf(await send(update({ state: "closed" }), named));
    refusalOf(await send(update({ state: "closed", labels: ["bug"] }), named));
  });

  // TEST_SCENARIO: the chart's own policy decides by the rule of one operation. A blocked relabel is refused with a text that names the label operation, and a close held by its operation's rule files an approval that records the operation; a call decided as the whole tool keeps its wording.
  it("names the operation that decided a call", async () => {
    const granted = [
      grantOf("conn-a", {
        access: {
          read: "allow",
          write: "allow",
          overrides: {},
          operations: { issue_write: { close: "ask", label: "block" } },
        },
      }),
    ];
    const { send, repo } = world(granted, {
      decisions: realDecisions(granted),
    });
    const update = (args: Record<string, unknown>) =>
      bodyOf(
        toolCall("issue_write", 1, {
          method: "update",
          issue_number: 7,
          ...args,
        }),
      );
    expect(
      JSON.parse(refusalOf(await send(update({ labels: ["bug"] }), named)).body)
        .error.message,
    ).toContain(
      'the label operation of the tool "issue_write" is blocked for this agent on the Connection "conn-a-name", so the call was not made.',
    );
    void send(update({ state: "closed" }), named);
    await vi.waitFor(() => expect(repo.inserts).toBe(1));
    expect(repo.rows[0]!.payload).toMatchObject({
      kind: "mcp_tool_call",
      tool: "issue_write",
      operation: "close",
    });
  });

  // TEST_SCENARIO: the sidecar is down or not started yet. The gate cannot tell the tool's rule, so it fails closed: the call is refused with a retry and never reaches the egress rules or the server.
  it("refuses a call when the sidecar cannot be reached", async () => {
    const closed = await startOpa();
    await closed.stop();
    const { send, ruleReads } = world([grantOf("conn-a")], {
      decisions: createOpaToolDecisions({
        opa: createOpaClient({ url: closed.url, timeoutMs: 500 }),
        requiredVersion: () => 0,
        refill: () => {},
      }),
    });
    undecidedRefusal(await send(bodyOf(toolCall("notes_search")), named));
    expect(ruleReads).toEqual([]);
  });

  // TEST_SCENARIO: a sidecar that restarted holds no data, so the policy gives no decision at all. Even a read tool is refused rather than read as allowed, and the sync is asked to refill the sidecar.
  it("refuses a call when the sidecar holds no data, and asks for a refill", async () => {
    const empty = await startOpa();
    try {
      let refills = 0;
      const { send } = world([grantOf("conn-a")], {
        decisions: createOpaToolDecisions({
          opa: createOpaClient({ url: empty.url }),
          requiredVersion: () => 0,
          refill: () => {
            refills += 1;
          },
        }),
      });
      undecidedRefusal(await send(bodyOf(toolCall("notes_search")), named));
      expect(refills).toBe(1);
    } finally {
      await empty.stop();
    }
  });

  // TEST_SCENARIO: the owner set the Connection to read only, and the push of the new data has not reached the sidecar yet. The sidecar's older data would allow the write, but a decision from a data version older than the last change is refused.
  it("refuses a decision made from data older than the last change", async () => {
    const client = createOpaClient({ url: opa.url });
    await client.putData(TOOL_ACCESS_DATA_PATH, {
      ...toolAccessDataOfGrants(
        { "agent-1": [grantOf("conn-a", { mode: "allow-all" })] },
        templateOf,
      ),
      version: 4,
    });
    const { send } = world([grantOf("conn-a", { mode: "read-only" })], {
      decisions: createOpaToolDecisions({
        opa: client,
        requiredVersion: () => 5,
        refill: () => {},
      }),
    });
    undecidedRefusal(await send(bodyOf(toolCall("notes_write")), named));
  });

  // TEST_SCENARIO: the sidecar's data does not hold the grant the database shows, as when a grant was added and its push has not landed. The policy denies with no rule, and the gate refuses with the retry, not as a blocked tool the owner would go looking for.
  it("refuses with a retry when the policy's data lacks the grant", async () => {
    const client = createOpaClient({ url: opa.url });
    await client.putData(TOOL_ACCESS_DATA_PATH, {
      ...toolAccessDataOfGrants({ "agent-1": [] }, templateOf),
      version: 1,
    });
    const { send } = world([grantOf("conn-a")], {
      decisions: createOpaToolDecisions({
        opa: client,
        requiredVersion: () => 1,
        refill: () => {},
      }),
    });
    undecidedRefusal(await send(bodyOf(toolCall("notes_write")), named));
  });
});
