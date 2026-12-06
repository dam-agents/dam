// TEST_OVERVIEW: a refusal at the gate's tool-access step names the source of the rule that refused the call, decided by the chart's policy in a real OPA. A rule from the Agent's description quotes the description's own words; a rule a person set says it is the Connection's owner's setting. Neither text names how the decision is made.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Connection, GrantToolAccess } from "api-server-api";
import { createToolAccessGate } from "../../modules/approvals/services/tool-access-gate.js";
import {
  heldToolAccess,
  toolAccessFor,
} from "../../modules/connections/domain/tool-access.js";
import {
  opaDecisionsOf,
  startOpa,
  toolAccessDataOfGrants,
  type AnsweredGrant,
  type RunningOpa,
  type TestToolOrigin,
} from "../helpers/opa.js";

const HOST = "mcp.example.com";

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

const ACCESS: GrantToolAccess = {
  read: "allow",
  write: "allow",
  overrides: { add_issue_comment: "block" },
  operations: { issue_write: { close: "block" } },
};

function gateOf(opa: RunningOpa, origins: readonly TestToolOrigin[]) {
  const grant: AnsweredGrant = {
    connection: CONNECTION,
    toolAccess: ACCESS,
    channels: null,
    origins,
  };
  const held = [grant];
  return createToolAccessGate({
    connections: {
      forAgent: async () => ({
        limiting: (request) => toolAccessFor(held, templateOf, request),
        held: () => heldToolAccess(held, templateOf),
        granted: (connectionId) => connectionId === "conn-a",
        sentry: false,
      }),
    },
    decisions: opaDecisionsOf(opa, () =>
      toolAccessDataOfGrants({ "agent-1": held }, templateOf),
    ),
    people: { of: async () => [] },
  });
}

async function refusalOf(
  gate: ReturnType<typeof gateOf>,
  name: string,
  args: Record<string, unknown> = {},
): Promise<string> {
  const outcome = await gate.check({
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
  if (outcome.kind !== "refuse")
    throw new Error(`not refused: ${outcome.kind}`);
  return JSON.parse(outcome.response.body).error.message;
}

const CLOSE = { method: "update", issue_number: 7, state: "closed" };

describe("a refusal names its rule's source", () => {
  let opa: RunningOpa;
  beforeAll(async () => {
    opa = await startOpa();
  });
  afterAll(async () => {
    await opa.stop();
  });

  // TEST_SCENARIO: the close operation of issue_write is blocked by a rule from the Agent's description, "Never closes issues.". Closing an issue is refused with the operation named and the description's words quoted, and nothing in the text names the mechanism.
  it("quotes the description for a rule from the description", async () => {
    const gate = gateOf(opa, [
      {
        rule: { tool: "issue_write", operation: "close" },
        origin: "description",
        reason: "Never closes issues.",
        updatedBy: "sentry",
      },
    ]);
    const text = await refusalOf(gate, "issue_write", CLOSE);
    expect(text).toContain(
      'the close operation of the tool "issue_write" is blocked for this agent on the Connection "github", so the call was not made. Its rule comes from this agent\'s description, which says: "Never closes issues."',
    );
    expect(text).not.toMatch(/OPA|Rego|sidecar|aiac|Sentry|policy/i);
  });

  // TEST_SCENARIO: add_issue_comment is blocked by a rule the owner set. The refusal says it is the Connection's owner's setting, and quotes no description.
  it("names the owner's setting for a rule a person set", async () => {
    const gate = gateOf(opa, [
      {
        rule: { tool: "add_issue_comment" },
        origin: "user",
        updatedBy: "user-1",
      },
    ]);
    const text = await refusalOf(gate, "add_issue_comment");
    expect(text).toContain(
      'the tool "add_issue_comment" is blocked for this agent on the Connection "github", so the call was not made. Its rule is a setting the Connection\'s owner chose for this agent.',
    );
    expect(text).not.toContain("description");
    expect(text).not.toMatch(/OPA|Rego|sidecar|aiac|Sentry|policy/i);
  });
});
