// TEST_OVERVIEW: the company security policy and an Agent's own policy grant and restrict operations of an Agent with Sentry on, through the gate's tool-access step and the chart's policy in a real OPA, as the plan's examples say. A company grant opens for developers and testers what the description blocks; a restrict never grants; a company restrict refuses what the Agent's policy grants; the Agent's policy narrows a company grant for that Agent only; and an owner's stricter rule stands over a grant. A grant needs every person behind the call to hold one of its roles, and nobody gets none. A remembered allow, and a grant that covers the call too, never lift a restrict a person does not meet, and a call nobody is behind is refused by every restrict that covers it. A refusal by the Agent's policy quotes it as the agent's policy and says only its owner changes it, and no text names how the decision is made.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Connection, GrantToolAccess } from "api-server-api";
import {
  createToolAccessGate,
  type ToolAccessPerson,
} from "../../modules/approvals/services/tool-access-gate.js";
import {
  heldToolAccess,
  toolAccessFor,
  type ToolAccessTemplate,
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

const templateOf = () =>
  ({
    toolAccess: { readTools: ["issue_read"] },
    defaultToolMode: "read-only",
  }) as unknown as ToolAccessTemplate;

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

const CAROL: ToolAccessPerson = { username: "carol", roles: [] };

/* UNIT_BOUNDARY_DESCRIPTION: qa-signoff's tool access from its description: it reads and writes, but never labels nor closes an issue. */
const DESCRIBED: GrantToolAccess = {
  read: "allow",
  write: "allow",
  overrides: {},
  operations: { issue_write: { label: "block", close: "block" } },
};
const DESCRIBED_ORIGINS: AnsweredGrant["origins"] = [
  {
    rule: { tool: "issue_write", operation: "label" },
    origin: "description",
    reason: "It never relabels issues.",
  },
  {
    rule: { tool: "issue_write", operation: "close" },
    origin: "description",
    reason: "It never closes issues.",
  },
];

const op = (operation: string) => [
  { host: HOST, tool: "issue_write", operation },
];
const COMPANY_GRANTS_LABEL = {
  id: "c-label",
  kind: "grant" as const,
  text: "Developers and testers may label issues.",
  operations: op("label"),
  agents: [],
  roles: ["developer", "tester"],
};
const COMPANY_RESTRICTS_CLOSE = {
  id: "c-close",
  kind: "restrict" as const,
  text: "Only testers close an issue.",
  operations: op("close"),
  agents: [],
  roles: ["tester"],
};
const COMPANY_GRANTS_TESTERS_CLOSE = {
  id: "c-testers-close",
  kind: "grant" as const,
  text: "Testers may close issues.",
  operations: op("close"),
  agents: [],
  roles: ["tester"],
};
const AGENT_GRANTS_DEVELOPERS_CLOSE = {
  id: "a-close",
  kind: "grant" as const,
  text: "Developers may close issues from this agent.",
  operations: op("close"),
  roles: ["developer"],
};
const AGENT_RESTRICTS_LABEL = {
  id: "a-label",
  kind: "restrict" as const,
  text: "Only testers label issues from this agent.",
  operations: op("label"),
  roles: ["tester"],
};

function gateOf(
  opa: RunningOpa,
  world: {
    access?: GrantToolAccess;
    answers?: AnsweredGrant["answers"];
    origins?: AnsweredGrant["origins"];
    company: TestCompanyRules;
    people: () => readonly ToolAccessPerson[];
  },
) {
  const held: AnsweredGrant[] = [
    {
      connection: CONNECTION,
      channels: null,
      toolAccess: world.access ?? DESCRIBED,
      origins: world.origins ?? (world.access ? [] : DESCRIBED_ORIGINS),
      ...(world.answers ? { answers: world.answers } : {}),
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

describe("policies that grant and restrict", () => {
  let opa: RunningOpa;
  beforeAll(async () => {
    opa = await startOpa();
  });
  afterAll(async () => {
    await opa.stop();
  });

  const on = (
    rules: TestCompanyRules["rules"],
    agent: NonNullable<TestCompanyRules["agentPolicies"]>[string] = [],
  ): TestCompanyRules => ({
    rules,
    agentPolicies: { "agent-1": agent },
    sentryAgents: ["agent-1"],
  });

  // TEST_SCENARIO: qa-signoff's description blocks labelling; the company grants it to developers and testers. Alice and Bob label, together too; Carol, with neither role, is refused by the description.
  it("opens for its roles what the description blocks", async () => {
    let people: ToolAccessPerson[] = [ALICE];
    const gate = gateOf(opa, {
      company: on([COMPANY_GRANTS_LABEL]),
      people: () => people,
    });
    expect((await outcomeOf(gate, "issue_write", LABEL)).kind).toBe("pass");
    people = [BOB, ALICE];
    expect((await outcomeOf(gate, "issue_write", LABEL)).kind).toBe("pass");
    people = [CAROL];
    expect(await refusalOf(gate, "issue_write", LABEL)).toContain(
      'this agent\'s description, which says: "It never relabels issues."',
    );
    people = [ALICE];
    expect((await outcomeOf(gate, "issue_write", CLOSE)).kind).toBe("refuse");
  });

  // TEST_SCENARIO: the workbench's description blocks closing, and the company restricts it to testers: Bob is still refused, by the description, since a restrict never grants.
  it("never grants by a restrict", async () => {
    const gate = gateOf(opa, {
      company: on([COMPANY_RESTRICTS_CLOSE]),
      people: () => [BOB],
    });
    const text = await refusalOf(gate, "issue_write", CLOSE);
    expect(text).toContain("It never closes issues.");
    expect(text).not.toContain("company security policy");
  });

  // TEST_SCENARIO: the Agent's policy grants closing to developers, and the company restricts it to testers: Alice is refused by the company's sentence; a person who is both closes.
  it("keeps a company restrict over an agent grant", async () => {
    let people: ToolAccessPerson[] = [ALICE];
    const gate = gateOf(opa, {
      company: on([COMPANY_RESTRICTS_CLOSE], [AGENT_GRANTS_DEVELOPERS_CLOSE]),
      people: () => people,
    });
    expect(await refusalOf(gate, "issue_write", CLOSE)).toContain(
      'because the company security policy says: "Only testers close an issue." and alice does not hold tester',
    );
    people = [{ username: "dana", roles: ["developer", "tester"] }];
    expect((await outcomeOf(gate, "issue_write", CLOSE)).kind).toBe("pass");
  });

  // TEST_SCENARIO: the company grants labelling to developers and testers, and qa-signoff's policy restricts it to testers: Alice is refused, quoting the agent's policy and saying only its owner changes it; Bob labels.
  it("narrows a company grant by the agent's policy", async () => {
    let people: ToolAccessPerson[] = [ALICE];
    const gate = gateOf(opa, {
      company: on([COMPANY_GRANTS_LABEL], [AGENT_RESTRICTS_LABEL]),
      people: () => people,
    });
    const text = await refusalOf(gate, "issue_write", LABEL);
    expect(text).toContain(
      'the label operation of the tool "issue_write" is blocked for this agent on the Connection "github", because the agent\'s policy says: "Only testers label issues from this agent." and alice does not hold tester, so the call was not made.',
    );
    expect(text).toContain("only its owner can change it");
    expect(text).not.toContain("company security policy");
    expect(text).not.toMatch(MECHANISM);
    people = [BOB];
    expect((await outcomeOf(gate, "issue_write", LABEL)).kind).toBe("pass");
  });

  // TEST_SCENARIO: the owner allows every other tool but blocks closing, and the company grants it to testers: Bob is refused by the owner's own rule; labelling, which the owner allows, passes.
  it("keeps the owner's stricter rule over a grant", async () => {
    const gate = gateOf(opa, {
      access: {
        read: "allow",
        write: "allow",
        overrides: {},
        operations: { issue_write: { close: "block" } },
      },
      company: on([COMPANY_GRANTS_TESTERS_CLOSE]),
      people: () => [BOB],
    });
    const text = await refusalOf(gate, "issue_write", CLOSE);
    expect(text).toContain('the close operation of the tool "issue_write"');
    expect(text).not.toContain("company security policy");
    expect(text).toContain(
      "a setting the Connection's owner chose for this agent",
    );
    expect((await outcomeOf(gate, "issue_write", LABEL)).kind).toBe("pass");
  });

  // TEST_SCENARIO: nobody signed in is behind the call, as in a scheduled run: the company grant opens nothing, so labelling stays blocked by the description.
  it("grants nothing to nobody", async () => {
    const gate = gateOf(opa, {
      company: on([COMPANY_GRANTS_LABEL]),
      people: () => [],
    });
    expect((await outcomeOf(gate, "issue_write", LABEL)).kind).toBe("refuse");
  });

  // TEST_SCENARIO: the owner's Ask once rule on labelling remembers an allow, the company grants labelling to developers and testers, and the Agent's policy restricts it to testers: Alice, a developer, is refused by the Agent's policy; Bob labels.
  it("refuses a remembered allow under a grant when a restrict is not met", async () => {
    let people: ToolAccessPerson[] = [ALICE];
    const gate = gateOf(opa, {
      access: {
        read: "allow",
        write: "allow",
        overrides: {},
        operations: { issue_write: { label: "ask_once" } },
      },
      answers: [
        {
          rule: { tool: "issue_write", operation: "label" },
          verdict: "allow",
        },
      ],
      company: on([COMPANY_GRANTS_LABEL], [AGENT_RESTRICTS_LABEL]),
      people: () => people,
    });
    expect(await refusalOf(gate, "issue_write", LABEL)).toContain(
      'because the agent\'s policy says: "Only testers label issues from this agent." and alice does not hold tester',
    );
    people = [BOB];
    expect((await outcomeOf(gate, "issue_write", LABEL)).kind).toBe("pass");
  });

  // TEST_SCENARIO: the Default allows every other tool, the company grants closing to testers and restricts it to testers, and nobody signed in is behind the call: the restrict refuses it and says nobody is behind the call.
  it("refuses a call nobody is behind under a grant and a restrict", async () => {
    const gate = gateOf(opa, {
      access: { read: "allow", write: "allow", overrides: {} },
      company: on([COMPANY_GRANTS_TESTERS_CLOSE, COMPANY_RESTRICTS_CLOSE]),
      people: () => [],
    });
    expect(await refusalOf(gate, "issue_write", CLOSE)).toContain(
      "nobody signed in is behind this call",
    );
  });
});
