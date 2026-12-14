// TEST_OVERVIEW: the gate's tool-access step tells the policy whom the Agent acts for: the people of the open turns of the Session that made the call, in the ACP relay's record, each by Keycloak username with their realm roles. The call names its Session by the Session token every Connection's MCP entry of the runtime carries: the gate checks its signature and that its Agent is the calling Agent, and the Agent's runtime maps the reference it names to the Session the relay knows. A call with no token, a malformed, altered or wrongly signed one, another Agent's, a plain reference in its place, or one whose reference the runtime does not know or cannot answer for, acts for nobody, as does a scheduled run's call while someone's turn is open in another Session, so a company rule that covers it refuses it. Alice and Bob in separate Sessions are each decided for themselves; two people in one Session (one steered the other's turn) get only what both may do. With no company rule the chart's policy gives the same decision for one person, two people and nobody.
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
import { createSessionPeople } from "../../modules/tool-policy/services/session-people.js";
import { createSessionTokens } from "../../modules/tool-policy/domain/session-token.js";
import type { ToolAccessData } from "../../modules/connections/domain/tool-access-data.js";
import {
  companyDataOf,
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

const tokens = createSessionTokens("the install's session token key");

const SESSIONS: Record<string, string> = {
  "ref-alice": "s-alice",
  "ref-bob": "s-bob",
  "ref-schedule": "s-schedule",
};

function world(
  decisionsOf: () => ToolAccessDecisions = () =>
    fakeOpaDecisionsOf(() => ({ "agent-1": [grant] }), templateOf),
  opts: { everyGrant?: boolean } = {},
) {
  const actingFor: ActingFor = createActingFor({ ttlMs: 60_000 });
  const lookups: string[] = [];
  let runtimeUp = true;
  const sessions = { ...SESSIONS };
  const warnings: string[] = [];
  const people = createSessionPeople({
    actingFor,
    tokens,
    warn: (message) => warnings.push(message),
    sessionOfRef: async (agentId, ref) => {
      lookups.push(`${agentId}:${ref}`);
      if (!runtimeUp) throw new Error("the runtime did not answer");
      return agentId === "agent-1" ? (sessions[ref] ?? null) : null;
    },
  });
  const queries: ToolAccessQuery[] = [];
  const decisions = decisionsOf();
  const gate = createToolAccessGate({
    connections: {
      forAgent: async () => ({
        limiting: (request) =>
          toolAccessFor([grant], templateOf, request, opts),
        held: () => heldToolAccess([grant], templateOf, opts),
        granted: (id) => id === grant.connection.id,
        sentry: opts.everyGrant === true,
      }),
    },
    decisions: {
      decide(query) {
        queries.push(query);
        return decisions.decide(query);
      },
    },
    people,
  });
  const callWith = (sessionToken: string | null, tool = "notes_write") =>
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
      sessionToken,
    });
  const call = async (sessionRef: string | null, tool = "notes_write") =>
    callWith(
      sessionRef?.trim()
        ? await tokens.issue("agent-1", sessionRef)
        : sessionRef,
      tool,
    );
  return {
    actingFor,
    queries,
    call,
    callWith,
    lookups,
    warnings,
    runtimeDown: () => {
      runtimeUp = false;
    },
    rewind: (ref: string, sessionId: string) => {
      sessions[ref] = sessionId;
    },
  };
}

const people = (q: ToolAccessQuery) => q.people?.map((p) => p.username) ?? null;

describe("the people in the tool-access decision", () => {
  // TEST_SCENARIO: Alice's turn is open in her Session; a call carrying her Session's reference is decided with her username and her realm roles.
  it("names the person of the Session's open turn, with their realm roles", async () => {
    const w = world();
    w.actingFor.promptRelayed("agent-1", "1:1", "s-alice", alice);
    await w.call("ref-alice");
    expect(w.queries.map((q) => q.people)).toEqual([
      [{ username: "alice", roles: ["developer"] }],
    ]);
  });

  // TEST_SCENARIO: Alice and Bob each run a turn in their own Session of the Agent at once; each Session's call is decided for its own person alone.
  it("decides Alice and Bob in separate Sessions each for themselves", async () => {
    const w = world();
    w.actingFor.promptRelayed("agent-1", "1:1", "s-alice", alice);
    w.actingFor.promptRelayed("agent-1", "2:1", "s-bob", bob);
    await w.call("ref-alice");
    await w.call("ref-bob");
    expect(w.queries.map(people)).toEqual([["alice"], ["bob"]]);
  });

  // TEST_SCENARIO: Bob steers Alice's turn in her Session; the next call is decided for both of them, and once the prompt is answered nobody is behind the Session's calls.
  it("adds a person who steers and drops the turn when it is answered", async () => {
    const w = world();
    w.actingFor.promptRelayed("agent-1", "1:1", "s-alice", alice);
    w.actingFor.joinedSession("agent-1", "s-alice", bob);
    await w.call("ref-alice");
    w.actingFor.turnEnded("agent-1", "1:1");
    await w.call("ref-alice");
    expect(w.queries.map(people)).toEqual([["alice", "bob"], null]);
  });

  // TEST_SCENARIO: a scheduled run calls in its own Session while Alice's turn is open in hers; the run's call acts for nobody, and so does a call with no Session reference, a blank one, one the runtime does not know, and one the runtime cannot answer for.
  it("acts for nobody outside the Session of an open turn", async () => {
    const w = world();
    w.actingFor.promptRelayed("agent-1", "1:1", "s-alice", alice);
    await w.call("ref-schedule");
    await w.call(null);
    await w.call("  ");
    await w.call("ref-unknown");
    w.runtimeDown();
    await w.call("ref-other");
    expect(w.queries.map(people)).toEqual([null, null, null, null, null]);
  });

  // TEST_SCENARIO: Alice's turn is open in her Session, and a call presents something other than the token the api-server signed for her Session: her plain reference, a malformed token, her token with its reference changed to Bob's, one signed with another key, and one the api-server signed for another Agent's Session of the same reference. Each acts for nobody, and the runtime is never asked about a reference such a call names.
  it("acts for nobody on a token it did not sign for the calling Agent", async () => {
    const w = world();
    w.actingFor.promptRelayed("agent-1", "1:1", "s-alice", alice);
    w.actingFor.promptRelayed("agent-1", "2:1", "s-bob", bob);
    const own = await tokens.issue("agent-1", "ref-alice");
    const [header, , signature] = own.split(".");
    const toBob = Buffer.from(
      JSON.stringify({ agent: "agent-1", ref: "ref-bob", iat: 1 }),
    ).toString("base64url");
    await w.callWith("ref-alice");
    await w.callWith("not.a-token");
    await w.callWith(`${header}.${toBob}.${signature}`);
    await w.callWith(
      await createSessionTokens("another key").issue("agent-1", "ref-alice"),
    );
    await w.callWith(await tokens.issue("agent-2", "ref-alice"));
    expect(w.queries.map(people)).toEqual([null, null, null, null, null]);
    expect(w.lookups).toEqual([]);
    expect(w.warnings).toHaveLength(5);
    await w.callWith(own);
    expect(w.queries.map(people).at(-1)).toEqual(["alice"]);
  });

  // TEST_SCENARIO: a Session's reference is mapped to its Session at every call, since the runtime may give it to another Session.
  it("asks the runtime for a Session's reference at every call", async () => {
    const w = world();
    await w.call("ref-alice");
    await w.call("ref-alice");
    expect(w.lookups).toEqual(["agent-1:ref-alice", "agent-1:ref-alice"]);
  });

  // TEST_SCENARIO: Alice prompts in her Session and rewinds it: the runtime gives her Session's reference to a new Session, where Bob prompts while her turn is still open in the old one. The call made with that reference is decided for Bob, not for Alice.
  it("decides a call after a rewind for the new Session's person", async () => {
    const w = world();
    w.actingFor.promptRelayed("agent-1", "1:1", "s-alice", alice);
    await w.call("ref-alice");
    w.rewind("ref-alice", "s-rewound");
    w.actingFor.promptRelayed("agent-1", "2:1", "s-rewound", bob);
    await w.call("ref-alice");
    expect(w.queries.map(people)).toEqual([["alice"], ["bob"]]);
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

  // TEST_SCENARIO: with no company rule, a call by Alice, by Alice and Bob, and by nobody gets the same verdict from the real policy: the write tool asks and the read tool passes.
  it("decides as before without company rules", async () => {
    const w = world(() =>
      opaDecisionsOf(opa, () =>
        toolAccessDataOfGrants({ "agent-1": [grant] }, templateOf),
      ),
    );
    const kinds = async () => [
      (await w.call("ref-alice", "notes_write")).kind,
      (await w.call("ref-alice", "notes_search")).kind,
    ];
    const nobody = await kinds();
    w.actingFor.promptRelayed("agent-1", "1:1", "s-alice", alice);
    const one = await kinds();
    w.actingFor.joinedSession("agent-1", "s-alice", bob);
    const two = await kinds();
    expect(nobody).toEqual(["hold", "pass"]);
    expect(one).toEqual(nobody);
    expect(two).toEqual(nobody);
  });

  // TEST_SCENARIO: the company policy reserves the write tool for testers. A scheduled run's call, made while Alice's turn is open in another Session, acts for nobody and is refused; Bob's call in his own Session is held as the tool rules ask, while a call that presents Bob's plain reference, or a token of Bob's Session signed with another key, is refused as nobody's; Alice's own call is refused naming her.
  it("refuses a scheduled run's covered call while someone's turn is open elsewhere", async () => {
    const company = companyDataOf({
      rules: [
        {
          id: "r-1",
          text: "Only testers may write notes.",
          operations: [{ host: HOST, tool: "notes_write", operation: null }],
          agents: [],
          roles: ["tester"],
        },
      ],
      sentryAgents: ["agent-1"],
    });
    const w = world(
      () =>
        opaDecisionsOf(
          opa,
          () =>
            ({
              ...toolAccessDataOfGrants({ "agent-1": [grant] }, templateOf),
              ...company,
            }) as ToolAccessData,
        ),
      { everyGrant: true },
    );
    w.actingFor.promptRelayed("agent-1", "1:1", "s-alice", alice);
    w.actingFor.promptRelayed("agent-1", "2:1", "s-bob", bob);
    const scheduled = await w.call("ref-schedule");
    expect(scheduled.kind).toBe("refuse");
    expect(
      scheduled.kind === "refuse" &&
        JSON.parse(scheduled.response.body).error.message,
    ).toContain(
      'the company security policy says: "Only testers may write notes." and nobody signed in is behind this call',
    );
    expect((await w.call("ref-bob")).kind).toBe("hold");
    const nobodys = (decision: Awaited<ReturnType<typeof w.call>>) =>
      decision.kind === "refuse" &&
      JSON.parse(decision.response.body).error.message.includes(
        "nobody signed in is behind this call",
      );
    expect(nobodys(await w.callWith("ref-bob"))).toBe(true);
    expect(
      nobodys(
        await w.callWith(
          await createSessionTokens("another key").issue("agent-1", "ref-bob"),
        ),
      ),
    ).toBe(true);
    const own = await w.call("ref-alice");
    expect(
      own.kind === "refuse" && JSON.parse(own.response.body).error.message,
    ).toContain("and alice does not hold tester");
  });
});
