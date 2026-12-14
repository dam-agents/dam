// TEST_OVERVIEW: a channel-limited grant the tool-access policy's data cannot hold on the host a request goes to, for an Agent with Sentry on, at the tool-access gate with the chart's policy in a real OPA. The policy decides every call of such an Agent and cannot place the grant, so a read of one of its channels is refused, whatever the grant's own rule says (Allow, Ask once with a remembered allow, Ask always), with a text that says the grant is limited to some channels and the policy cannot place it. With Sentry off the same grant keeps its own rule, decided in the api-server, as before Sentry, where an Ask once rule asks every time. A grant the policy can see is decided by the policy alone, with Sentry on as with it off, and a call that is not a read of a picked channel is refused by the channel limit, as before.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Connection, GrantToolAccess, ToolRule } from "api-server-api";
import {
  createToolAccessGate,
  type ToolAccessGateOutcome,
} from "../../modules/approvals/services/tool-access-gate.js";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import {
  heldToolAccess,
  toolAccessFor,
  type ToolAccessTemplate,
} from "../../modules/connections/domain/tool-access.js";
import {
  companyDataOf,
  opaDecisionsOf,
  startOpa,
  toolAccessDataOfGrants,
  type AnsweredGrant,
  type RunningOpa,
  type TestToolAnswer,
} from "../helpers/opa.js";

const SLACK = "mcp.slack.com";
const GENERAL = "C0123456789";
const OTHER = "C0999999999";

const templates = createConnectionTemplateRegistry(
  buildCatalog({ slack: { clientId: "slack-client", clientSecret: "shh" } }),
);
const slack = templates.get("slack")!;
const templateOf = (templateId: string): ToolAccessTemplate | undefined =>
  templateId === "slack" ? slack : undefined;

function connectionOf(id: string, server: boolean): Connection {
  return {
    id,
    ownerId: "user-1",
    templateId: "slack",
    name: `${id}-name`,
    inputs: {},
    auth: {
      kind: "oauth",
      clientId: "slack-client",
      scopes: [],
      accessTokenRef: { storeId: "test", path: id, field: "access_token" },
    },
    contributions: [
      {
        kind: "egress-inject",
        host: SLACK,
        headerName: "Authorization",
        valueFormat: "Bearer {value}",
      },
      ...(server
        ? [{ kind: "mcp-entry", name: id, url: `https://${SLACK}/mcp` }]
        : []),
    ],
  } as unknown as Connection;
}

const allowAll: AnsweredGrant = {
  connection: connectionOf("a", true),
  toolAccess: { read: "allow", write: "allow", overrides: {} },
  channels: null,
};

/* UNIT_BOUNDARY_DESCRIPTION: the limited grant C, unseen on the Slack host (no MCP server of its own, beside the allow-all grant A the policy sees) or seen (its own server on that host). */
function grantsOf(
  seen: boolean,
  access: GrantToolAccess,
  answers: readonly TestToolAnswer[] = [],
): AnsweredGrant[] {
  const c: AnsweredGrant = {
    connection: connectionOf("c", seen),
    toolAccess: access,
    channels: [GENERAL],
    answers,
  };
  return seen ? [c] : [allowAll, c];
}

let opa: RunningOpa;
beforeAll(async () => {
  opa = await startOpa();
});
afterAll(async () => {
  await opa.stop();
});

async function check(
  grants: readonly AnsweredGrant[],
  sentry: boolean,
  channel = GENERAL,
): Promise<ToolAccessGateOutcome> {
  const opts = sentry ? { everyGrant: true } : {};
  const gate = createToolAccessGate({
    connections: {
      forAgent: async () => ({
        limiting: (r) => toolAccessFor(grants, templateOf, r, opts),
        held: () => heldToolAccess(grants, templateOf, opts),
        granted: (id) => grants.some((grant) => grant.connection.id === id),
        sentry,
      }),
    },
    decisions: opaDecisionsOf(opa, () => ({
      ...toolAccessDataOfGrants({ "agent-1": grants }, templateOf),
      ...(sentry
        ? companyDataOf({ rules: [], sentryAgents: ["agent-1"] })
        : {}),
    })),
    people: { of: async () => [] },
  });
  return gate.check({
    agentId: "agent-1",
    identity: { ownerSub: "user-1", agentId: "agent-1" } as never,
    via: undefined,
    host: SLACK,
    tls: true,
    tlsHost: SLACK,
    method: "POST",
    path: "/mcp",
    connectionId: null,
    body: {
      sent: true,
      partial: false,
      bytes: new TextEncoder().encode(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "slack_read_channel",
            arguments: { channel_id: channel },
          },
        }),
      ),
    },
  });
}

function shortly(outcome: ToolAccessGateOutcome): string {
  if (outcome.kind === "hold")
    return `hold ${outcome.toolCall.connection.connectionId}`;
  if (outcome.kind === "pass") return `pass ${outcome.connectionIds.join(",")}`;
  return `refuse ${JSON.parse(outcome.response.body).error.message as string}`;
}

const access = (read: ToolRule): GrantToolAccess => ({
  read,
  write: "allow",
  overrides: {},
});
const REMEMBERED_ALLOW: TestToolAnswer[] = [
  { rule: { group: "read" }, verdict: "allow" },
];
const RULES = [
  ["Allow", access("allow"), []],
  ["Ask once, with a remembered allow", access("ask_once"), REMEMBERED_ALLOW],
  ["Ask always", access("ask"), []],
] as const;

const UNPLACED =
  'refuse Refused by the platform\'s egress gateway, not by mcp.slack.com: the Connection "c-name" is limited to the channels its owner picked, and the tool access of an agent with Sentry is decided by the policy, which cannot place this Connection\'s grant, so the call of "slack_read_channel" was not made. Only the owner can change the grant, signed in, in this agent\'s Connections.';

describe("a channel-limited grant the policy cannot see, with Sentry on", () => {
  // TEST_SCENARIO: C's read rule is Allow, Ask once with a remembered allow, or Ask always, and C is unseen: with Sentry on the read of its picked channel is refused, with the text that says the policy cannot place C's grant, and nothing is held.
  it.each(RULES)("refuses a read under %s", async (_name, rule, answers) => {
    expect(shortly(await check(grantsOf(false, rule, answers), true))).toBe(
      UNPLACED,
    );
  });

  // TEST_SCENARIO: the same three rules with Sentry off: C keeps its own rule, decided in the api-server, where an Ask once rule asks as Ask always does, so the read passes or is held for C, as where the policy sees C with that rule.
  it.each(RULES)(
    "decides a read under %s by the grant's own rule with Sentry off",
    async (_name, rule, answers) => {
      const unseen = await check(grantsOf(false, rule, answers), false);
      const asked = rule.read === "ask_once" ? access("ask") : rule;
      expect(shortly(unseen)).toBe(
        shortly(await check(grantsOf(true, asked), false)),
      );
      expect(shortly(unseen)).not.toContain("cannot place");
    },
  );

  // TEST_SCENARIO: C is seen on the host: with Sentry on and no company rule, the policy decides the read as it does with Sentry off, and no text names a grant the policy cannot place.
  it.each(RULES)(
    "leaves a grant the policy sees to the policy, under %s",
    async (_name, rule, answers) => {
      const on = await check(grantsOf(true, rule, answers), true);
      const off = await check(grantsOf(true, rule, answers), false);
      expect(on).toEqual(off);
      expect(shortly(on)).not.toContain("cannot place");
    },
  );

  // TEST_SCENARIO: a read of a channel C's owner did not pick is refused by the channel limit, with Sentry on as with it off.
  it("refuses a read of another channel by the channel limit", async () => {
    const on = await check(grantsOf(false, access("allow")), true, OTHER);
    const off = await check(grantsOf(false, access("allow")), false, OTHER);
    expect(on).toEqual(off);
    expect(shortly(on)).toContain("lets this agent read only");
  });
});
