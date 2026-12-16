// TEST_OVERVIEW: the company security policy's rules decide every tool call of an Agent with Sentry on, through the gate's tool-access step and the chart's policy in a real OPA. Every person the Agent acts for must hold one of the roles of every rule that covers the call, and nobody at all holds none. A rule reserving an operation for testers refuses a developer and lets a tester through; a rule reserving an Agent for testers refuses a developer on every operation; two people get only what both may do; a call with nobody behind it is refused. A refusal quotes the policy's sentence and names the person, and never names how the decision is made. An ask of the tool rules that a company rule refuses is refused at once. An Agent with Sentry off is not decided by the company rules. On an Agent with Sentry on every grant is asked about, an allow-all one included, since the company rules may decide any call.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Connection, GrantToolAccess } from "api-server-api";
import {
  createToolAccessGate,
  type ToolAccessPerson,
} from "../../modules/approvals/services/tool-access-gate.js";
import {
  heldToolAccess,
  toolAccessFor,
} from "../../modules/connections/domain/tool-access.js";
import type { ToolAccessData } from "../../modules/connections/domain/tool-access-data.js";
import {
  companyDataOf,
  opaDecisionsOf,
  startOpa,
  toolAccessDataOfGrants,
  type AnsweredGrant,
  type RunningOpa,
  type TestCompanyRules,
} from "../helpers/opa.js";

const HOST = "api.githubcopilot.com";

const templateOf = () => ({
  toolAccess: { readTools: ["issue_read"] },
  defaultToolMode: "read-only" as const,
  authKind: "oauth" as const,
  contributions: [],
});

const CONNECTION = {
  id: "conn-a",
  ownerId: "user-1",
  templateId: "github",
  name: "github",
  inputs: {},
  auth: {
    kind: "oauth",
    clientId: "cid",
    scopes: [],
    accessTokenRef: { storeId: "test", path: "conn-a", field: "access_token" },
  },
  contributions: [
    {
      kind: "egress-inject",
      host: HOST,
      headerName: "Authorization",
      valueFormat: "Bearer {value}",
    },
    { kind: "mcp-entry", name: "github", url: `https://${HOST}/mcp` },
  ],
} as unknown as Connection;

const ALICE: ToolAccessPerson = { username: "alice", roles: ["developer"] };
const BOB: ToolAccessPerson = { username: "bob", roles: ["tester"] };

const CLOSE_RULE = {
  id: "r-close",
  text: "Only testers may close issues.",
  operations: [{ host: HOST, tool: "issue_write", operation: "close" }],
  agents: [],
  roles: ["tester"],
};

const QA_RULE = {
  id: "r-qa",
  text: "The QA sign-off agent is used by testers only.",
  operations: [],
  agents: ["agent-1"],
  roles: ["tester"],
};

function gateOf(
  opa: RunningOpa,
  world: {
    access?: GrantToolAccess;
    company: TestCompanyRules;
    people: () => readonly ToolAccessPerson[];
  },
) {
  const held: AnsweredGrant[] = [
    {
      connection: CONNECTION,
      channels: null,
      toolAccess: world.access ?? {
        read: "allow",
        write: "allow",
        overrides: {},
      },
    },
  ];
  return createToolAccessGate({
    connections: {
      forAgent: async () => ({
        limiting: (request) =>
          toolAccessFor(held, templateOf, request, {
            everyGrant: world.company.sentryAgents.includes("agent-1"),
          }),
        held: () =>
          heldToolAccess(held, templateOf, {
            everyGrant: world.company.sentryAgents.includes("agent-1"),
          }),
        granted: (connectionId) => connectionId === "conn-a",
        sentry: world.company.sentryAgents.includes("agent-1"),
      }),
    },
    decisions: opaDecisionsOf(
      opa,
      () =>
        ({
          ...toolAccessDataOfGrants({ "agent-1": held }, templateOf),
          ...companyDataOf(world.company),
        }) as ToolAccessData,
    ),
    people: { of: async () => world.people() },
  });
}

async function outcomeOf(
  gate: ReturnType<typeof gateOf>,
  name: string,
  args: Record<string, unknown> = {},
) {
  return gate.check({
    agentId: "agent-1",
    identity: { ownerSub: "user-1", agentId: "agent-1" },
    via: undefined,
    host: HOST,
    tls: true,
    tlsHost: HOST,
    method: "POST",
    path: "/mcp",
    connectionId: "conn-a",
    body: {
      sent: true,
      partial: false,
      bytes: new TextEncoder().encode(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      ),
    },
  });
}

async function refusalOf(
  gate: ReturnType<typeof gateOf>,
  name: string,
  args: Record<string, unknown> = {},
): Promise<string> {
  const outcome = await outcomeOf(gate, name, args);
  if (outcome.kind !== "refuse")
    throw new Error(`not refused: ${outcome.kind}`);
  return JSON.parse(outcome.response.body).error.message;
}

const CLOSE = { method: "update", issue_number: 7, state: "closed" };
const LABEL = { method: "update", issue_number: 7, labels: ["needs a fix"] };
const MECHANISM = /OPA|Rego|sidecar|aiac|\bdg\b|Sentry/i;

describe("the company security policy's rules", () => {
  let opa: RunningOpa;
  beforeAll(async () => {
    opa = await startOpa();
  });
  afterAll(async () => {
    await opa.stop();
  });

  const on = (rules: TestCompanyRules["rules"]): TestCompanyRules => ({
    rules,
    sentryAgents: ["agent-1"],
  });

  // TEST_SCENARIO: "Only testers may close issues." Alice, a developer, asks the Agent to close an issue: the call is refused, and the text quotes the sentence and says alice does not hold tester. Bob, a tester, closes it.
  it("reserves an operation for testers", async () => {
    let people = [ALICE];
    const gate = gateOf(opa, {
      company: on([CLOSE_RULE]),
      people: () => people,
    });
    const text = await refusalOf(gate, "issue_write", CLOSE);
    expect(text).toContain(
      'the close operation of the tool "issue_write" is blocked for this agent on the Connection "github", because the company security policy says: "Only testers may close issues." and alice does not hold tester, so the call was not made.',
    );
    expect(text).toContain("only an Operator can change it");
    expect(text).toContain(
      "The company security policy applies to every agent it is turned on for;",
    );
    expect(text).not.toMatch(MECHANISM);
    expect((await outcomeOf(gate, "issue_write", LABEL)).kind).toBe("pass");
    people = [BOB];
    expect((await outcomeOf(gate, "issue_write", CLOSE)).kind).toBe("pass");
  });

  // TEST_SCENARIO: "The QA sign-off agent is used by testers only." Every operation of that Agent is refused for alice, the read tools included, and allowed for bob.
  it("reserves an Agent for testers on every operation", async () => {
    let people = [ALICE];
    const gate = gateOf(opa, { company: on([QA_RULE]), people: () => people });
    for (const [tool, args] of [
      ["issue_read", {}],
      ["add_issue_comment", {}],
      ["issue_write", CLOSE],
      ["issue_write", LABEL],
    ] as const) {
      const text = await refusalOf(gate, tool, args);
      expect(text).toContain(
        'because the company security policy says: "The QA sign-off agent is used by testers only." and alice does not hold tester',
      );
    }
    people = [BOB];
    expect((await outcomeOf(gate, "issue_read")).kind).toBe("pass");
  });

  // TEST_SCENARIO: bob's turn is steered by alice, so the Agent acts for both: it may only do what both may, so closing is refused naming alice, and labelling goes through.
  it("gives two people only what both may do", async () => {
    const gate = gateOf(opa, {
      company: on([CLOSE_RULE]),
      people: () => [BOB, ALICE],
    });
    expect(await refusalOf(gate, "issue_write", CLOSE)).toContain(
      "and alice does not hold tester",
    );
    expect((await outcomeOf(gate, "issue_write", LABEL)).kind).toBe("pass");
  });

  // TEST_SCENARIO: nobody is behind the call, as in a scheduled run: a rule that covers it refuses it, and says nobody signed in is behind it; a call no rule covers goes through.
  it("refuses a covered call with nobody behind it", async () => {
    const gate = gateOf(opa, { company: on([CLOSE_RULE]), people: () => [] });
    expect(await refusalOf(gate, "issue_write", CLOSE)).toContain(
      'the company security policy says: "Only testers may close issues." and nobody signed in is behind this call',
    );
    expect((await outcomeOf(gate, "issue_write", LABEL)).kind).toBe("pass");
  });

  // TEST_SCENARIO: the tool rules ask always for every write tool; alice's close is refused at once, not held, and bob's is held for the owner as before.
  it("refuses an ask a company rule does not allow", async () => {
    let people = [ALICE];
    const gate = gateOf(opa, {
      access: { read: "allow", write: "ask", overrides: {} },
      company: on([CLOSE_RULE]),
      people: () => people,
    });
    expect((await outcomeOf(gate, "issue_write", CLOSE)).kind).toBe("refuse");
    people = [BOB];
    expect((await outcomeOf(gate, "issue_write", CLOSE)).kind).toBe("hold");
  });

  // TEST_SCENARIO: the Agent has Sentry off, so the company rules do not decide its calls.
  it("leaves an Agent with Sentry off alone", async () => {
    const gate = gateOf(opa, {
      company: { rules: [CLOSE_RULE, QA_RULE], sentryAgents: [] },
      people: () => [ALICE],
    });
    expect((await outcomeOf(gate, "issue_write", CLOSE)).kind).toBe("pass");
  });
});
