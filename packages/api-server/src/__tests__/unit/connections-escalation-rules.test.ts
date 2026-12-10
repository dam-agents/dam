import { describe, expect, it } from "vitest";
import type { Connection } from "api-server-api";
import { grantBoundary } from "../../core/escalation.js";
import {
  grantEscalation,
  type GrantCheck,
  type HeldGrant,
} from "../../modules/connections/domain/grant-escalation.js";

// TEST_OVERVIEW: the rules that hold a grant of Connections to what its granting principal holds, as pure decisions: whose grants bound a request, and which grant is refused.

const person: GrantCheck["principal"] = { kind: "user", id: "ada" };
const builder: GrantCheck["principal"] = { kind: "agent", id: "builder" };

function grantCheck(
  principal: GrantCheck["principal"],
  parents: Record<string, string>,
): GrantCheck {
  return {
    principal,
    parentOf: async (agentId) => parents[agentId] ?? null,
    reaches: async () => () => true,
  };
}

function held(
  connectionId: string,
  over: Partial<HeldGrant> = {},
): [string, HeldGrant] {
  return [
    connectionId,
    {
      connectionId,
      scope: null,
      toolAccess: null,
      channels: null,
      ...over,
    },
  ];
}

describe("whose grants bound a request", () => {
  const parents = { tester: "builder" };

  // TEST_SCENARIO: an Agent that acts is the boundary itself, whoever it grants to: its sub-agent, itself, or an Agent that is not its own
  it.each(["tester", "builder", "scratch"])(
    "holds an Agent that grants to %s to what that Agent holds",
    async (target) => {
      expect(
        await grantBoundary(grantCheck(builder, parents), false, target),
      ).toBe("builder");
    },
  );

  // TEST_SCENARIO: an Agent is never read as signed in, and a wrong flag must not lift its boundary
  it("holds an Agent to itself even when the request is flagged signed in", async () => {
    expect(
      await grantBoundary(grantCheck(builder, parents), true, "tester"),
    ).toBe("builder");
  });

  // TEST_SCENARIO: a person signed in grants a sub-agent more than its parent holds, so nothing bounds them
  it("bounds a person signed in by nothing, on a sub-agent too", async () => {
    expect(
      await grantBoundary(grantCheck(person, parents), true, "tester"),
    ).toBeNull();
    expect(
      await grantBoundary(grantCheck(person, parents), true, "scratch"),
    ).toBeNull();
  });

  // TEST_SCENARIO: a person's API key, which an Agent or a script may hold, grants a sub-agent only what its parent holds
  it("holds a person's API key on a sub-agent to that sub-agent's parent", async () => {
    expect(
      await grantBoundary(grantCheck(person, parents), false, "tester"),
    ).toBe("builder");
  });

  // TEST_SCENARIO: an Agent the account holds has no parent, so a person's API key grants it what the person owns, as before
  it("bounds a person's API key by nothing on an Agent with no parent", async () => {
    expect(
      await grantBoundary(grantCheck(person, parents), false, "scratch"),
    ).toBeNull();
  });
});

function connection(
  id: string,
  templateId: string,
  contributions: Connection["contributions"] = [],
): Connection {
  return {
    id,
    ownerId: "ada",
    templateId,
    name: id,
    inputs: {},
    auth: { kind: "none" },
    contributions,
  };
}

const owned = new Map<string, Connection>([
  ["weather", connection("weather", "custom-header")],
  ["news", connection("news", "custom-header")],
  ["slack", connection("slack", "slack")],
  [
    "bot-token",
    connection("bot-token", "custom-header", [
      {
        kind: "egress-inject",
        host: "Slack.com:443",
        headerName: "Authorization",
        valueFormat: "Bearer {token}",
      },
    ]),
  ],
  [
    "workspace-api",
    connection("workspace-api", "custom-header", [
      {
        kind: "egress-sign",
        host: "files.slack.com",
        region: "us-east-1",
        service: "s3",
      },
    ]),
  ],
  [
    "slack-mcp",
    connection("slack-mcp", "custom-mcp", [
      {
        kind: "mcp-entry",
        name: "slack",
        url: "https://mcp.slack.com/mcp",
      },
    ]),
  ],
  [
    "lookalike",
    connection("lookalike", "custom-header", [
      {
        kind: "egress-inject",
        host: "notslack.com",
        headerName: "Authorization",
        valueFormat: "Bearer {token}",
      },
      {
        kind: "egress-allow",
        host: "slack.com",
      },
    ]),
  ],
]);
const connectionOf = (id: string) => owned.get(id);

describe("which grant is refused", () => {
  // TEST_SCENARIO: every Connection of the grant is one the boundary Agent holds, and none reaches Slack
  it("lets through a grant of Connections the boundary Agent holds", () => {
    const holds = new Map([held("weather"), held("news"), held("lookalike")]);
    expect(
      grantEscalation(["weather", "news", "lookalike"], holds, connectionOf),
    ).toBeNull();
    expect(grantEscalation([], holds, connectionOf)).toBeNull();
  });

  // TEST_SCENARIO: one Connection of the grant is not among the boundary Agent's grants
  it("refuses a Connection the boundary Agent does not hold, and names it", () => {
    const holds = new Map([held("weather")]);
    expect(grantEscalation(["weather", "news"], holds, connectionOf)).toEqual({
      reason: "not-held",
      connectionId: "news",
    });
    expect(grantEscalation(["news"], new Map(), connectionOf)).toEqual({
      reason: "not-held",
      connectionId: "news",
    });
  });

  // TEST_SCENARIO: the boundary Agent holds the grant, but the request cannot read the Connection, so it is refused rather than passed on unread
  it("refuses a held Connection the request cannot read", () => {
    expect(
      grantEscalation(["gone"], new Map([held("gone")]), connectionOf),
    ).toEqual({ reason: "not-held", connectionId: "gone" });
  });

  // TEST_SCENARIO: a Slack Connection is the owner's to grant, whether the boundary Agent holds it with a channel limit or with none
  it.each([
    ["with no limit", null],
    ["with a channel limit", ["C1"]],
    ["with an empty limit", []],
  ])("refuses the Slack Account the boundary Agent holds %s", (_, channels) => {
    expect(
      grantEscalation(
        ["weather", "slack"],
        new Map([held("weather"), held("slack", { channels })]),
        connectionOf,
      ),
    ).toEqual({ reason: "slack", connectionId: "slack" });
  });

  // TEST_SCENARIO: a Connection of another template that sends a credential to, signs for, or names an MCP server on a Slack host is a Slack Connection too, so a second credential on the host cannot pass Slack on
  it.each(["bot-token", "workspace-api", "slack-mcp"])(
    "refuses %s, which reaches a Slack host",
    (id) => {
      expect(grantEscalation([id], new Map([held(id)]), connectionOf)).toEqual({
        reason: "slack",
        connectionId: id,
      });
    },
  );
});
