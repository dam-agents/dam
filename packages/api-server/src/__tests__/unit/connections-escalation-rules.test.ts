import { describe, expect, it } from "vitest";
import type { Connection } from "api-server-api";
import { grantBoundary } from "../../core/escalation.js";
import {
  grantEscalation,
  type GrantCheck,
  type HeldGrant,
} from "../../modules/connections/domain/grant-escalation.js";
import { isSlackConnection } from "../../modules/connections/domain/slack-connection.js";

// TEST_OVERVIEW: the rules that hold a grant of Connections to what its granting principal holds, as pure decisions: whose grants bound a request, which grant is refused, and which Connection reaches Slack, which only a person signed in gives.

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
describe("which grant is refused", () => {
  // TEST_SCENARIO: every Connection of the grant is one the boundary Agent holds, a Slack Account among them: what Slack needs is decided where the grant is written, not here
  it("lets through a grant of Connections the boundary Agent holds", () => {
    const holds = new Map([
      held("weather"),
      held("news"),
      held("slack", { channels: ["C1"] }),
    ]);
    expect(grantEscalation(["weather", "news", "slack"], holds)).toBeNull();
    expect(grantEscalation([], holds)).toBeNull();
  });

  // TEST_SCENARIO: one Connection of the grant is not among the boundary Agent's grants
  it("refuses a Connection the boundary Agent does not hold, and names it", () => {
    const holds = new Map([held("weather")]);
    expect(grantEscalation(["weather", "news"], holds)).toEqual({
      reason: "not-held",
      connectionId: "news",
    });
    expect(grantEscalation(["news"], new Map())).toEqual({
      reason: "not-held",
      connectionId: "news",
    });
  });
});

describe("which Connection reaches Slack", () => {
  // TEST_SCENARIO: the Slack Account, and a Connection of another template that sends a credential to, signs for, or names an MCP server on a Slack host, so a second credential on the host is a Slack Connection too
  it.each(["slack", "bot-token", "workspace-api", "slack-mcp"])(
    "reads %s as a Slack Connection",
    (id) => {
      expect(isSlackConnection(owned.get(id)!)).toBe(true);
    },
  );

  // TEST_SCENARIO: a host that only ends in the same letters, an allow rule that sends no credential, and a Connection with no Slack host at all
  it.each(["lookalike", "weather"])("reads %s as no Slack Connection", (id) => {
    expect(isSlackConnection(owned.get(id)!)).toBe(false);
  });
});
