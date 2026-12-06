// TEST_OVERVIEW: the gate's tool-access step tells the policy whom the Agent acts for: the people of the Agent's open turns in the ACP relay's record, each by Keycloak username with their realm roles, so a rule can depend on the person who asked. The record is read in the same process for each request. A call with nobody behind it (a scheduled run, or a channel turn without a signed-in Sender, neither of which opens a turn in the relay) gives people null. No rule reads the people yet, so the chart's policy in a real OPA gives the same decision for one person, two people and nobody.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Connection } from "api-server-api";
import {
  createToolAccessGate,
  type ToolAccessDecisions,
  type ToolAccessQuery,
} from "../../modules/approvals/services/tool-access-gate.js";
import type { GatewayBody } from "../../modules/approvals/domain/check-body.js";
import {
  heldToolAccess,
  toolAccessFor,
  type GrantedConnection,
} from "../../modules/connections/domain/tool-access.js";
import {
  createActingFor,
  type ActingFor,
} from "../../modules/tool-policy/domain/acting-for.js";
import {
  fakeOpaDecisionsOf,
  opaDecisionsOf,
  startOpa,
  toolAccessDataOfGrants,
  type RunningOpa,
} from "../helpers/opa.js";

const HOST = "mcp.example.com";

const template = {
  toolAccess: { readTools: ["notes_search"] },
  defaultToolMode: "needs-approval" as const,
  authKind: "oauth" as const,
  contributions: [],
};
const templateOf = (templateId: string) =>
  templateId === "notes" ? template : undefined;

const grant: GrantedConnection = {
  connection: {
    id: "conn-a",
    ownerId: "alice-sub",
    templateId: "notes",
    name: "conn-a-name",
    inputs: {},
    auth: {
      kind: "oauth",
      clientId: "cid",
      scopes: [],
      accessTokenRef: { storeId: "test", path: "conn-a", field: "t" },
    },
    contributions: [
      {
        kind: "egress-inject",
        host: HOST,
        headerName: "Authorization",
        valueFormat: "Bearer {value}",
      },
      { kind: "mcp-entry", name: "conn-a", url: `https://${HOST}/mcp` },
    ],
  } as unknown as Connection,
  toolAccess: null,
  channels: null,
};

const alice = { sub: "alice-sub", username: "alice", roles: ["developer"] };
const bob = { sub: "bob-sub", username: "bob", roles: ["tester"] };

function bodyOf(tool: string): GatewayBody {
  return {
    sent: true,
    partial: false,
    bytes: new TextEncoder().encode(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: tool, arguments: {} },
      }),
    ),
  };
}

function world(
  decisionsOf: () => ToolAccessDecisions = () =>
    fakeOpaDecisionsOf(() => ({ "agent-1": [grant] }), templateOf),
) {
  const actingFor: ActingFor = createActingFor({ ttlMs: 60_000 });
  const queries: ToolAccessQuery[] = [];
  const decisions = decisionsOf();
  const gate = createToolAccessGate({
    connections: {
      forAgent: async () => ({
        limiting: (request) => toolAccessFor([grant], templateOf, request),
        held: () => heldToolAccess([grant], templateOf),
        granted: (id) => id === grant.connection.id,
      }),
    },
    decisions: {
      decide(query) {
        queries.push(query);
        return decisions.decide(query);
      },
    },
    people: actingFor,
  });
  const call = (tool = "notes_write") =>
    gate.check({
      agentId: "agent-1",
      identity: { ownerSub: "alice-sub", agentId: "agent-1" },
      via: undefined,
      host: HOST,
      tls: true,
      tlsHost: HOST,
      method: "POST",
      path: "/mcp",
      connectionId: "conn-a",
      body: bodyOf(tool),
    });
  return { actingFor, queries, call };
}

describe("the people in the tool-access decision", () => {
  // TEST_SCENARIO: Alice's turn is open on the Agent; the policy is asked with her username and her realm roles, so a company rule could later depend on her being a developer.
  it("names the person of the Agent's open turn, with their realm roles", async () => {
    const w = world();
    w.actingFor.promptRelayed("agent-1", "1:1", "s1", alice);
    await w.call();
    expect(w.queries.map((q) => q.people)).toEqual([
      [{ username: "alice", roles: ["developer"] }],
    ]);
  });

  // TEST_SCENARIO: Bob steers Alice's turn; the next call is decided for both of them, and once the prompt is answered nobody is behind the Agent's calls.
  it("adds a person who steers and drops the turn when it is answered", async () => {
    const w = world();
    w.actingFor.promptRelayed("agent-1", "1:1", "s1", alice);
    w.actingFor.joinedSession("agent-1", "s1", bob);
    await w.call();
    w.actingFor.turnEnded("agent-1", "1:1");
    await w.call();
    expect(w.queries.map((q) => q.people)).toEqual([
      [
        { username: "alice", roles: ["developer"] },
        { username: "bob", roles: ["tester"] },
      ],
      null,
    ]);
  });

  // TEST_SCENARIO: a scheduled run, or a channel turn without a signed-in Sender, opens no turn in the relay; the policy is told that nobody is behind the call, rather than being given anyone's roles.
  it("gives no person for a call with nobody behind it", async () => {
    const w = world();
    w.actingFor.promptRelayed("agent-2", "1:1", "s9", bob);
    await w.call();
    expect(w.queries.map((q) => q.people)).toEqual([null]);
  });
});

describe("the chart's policy given the people", () => {
  let opa: RunningOpa;
  beforeAll(async () => {
    opa = await startOpa();
  });
  afterAll(async () => {
    await opa.stop();
  });

  // TEST_SCENARIO: no company rule reads the people yet, so a call by Alice, by Alice and Bob, and by nobody gets the same verdict from the real policy: the write tool asks and the read tool passes.
  it("accepts the people and decides as before", async () => {
    const w = world(() =>
      opaDecisionsOf(opa, () =>
        toolAccessDataOfGrants({ "agent-1": [grant] }, templateOf),
      ),
    );
    const kinds = async () => [
      (await w.call("notes_write")).kind,
      (await w.call("notes_search")).kind,
    ];
    const nobody = await kinds();
    w.actingFor.promptRelayed("agent-1", "1:1", "s1", alice);
    const one = await kinds();
    w.actingFor.joinedSession("agent-1", "s1", bob);
    const two = await kinds();
    expect(nobody).toEqual(["hold", "pass"]);
    expect(one).toEqual(nobody);
    expect(two).toEqual(nobody);
    expect(w.queries.map((q) => q.people?.length ?? 0)).toEqual([
      0, 0, 1, 1, 2, 2,
    ]);
  });
});
