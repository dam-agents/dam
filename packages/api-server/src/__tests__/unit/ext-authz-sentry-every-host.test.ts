// TEST_OVERVIEW: the hosts a request names, for an Agent with Sentry on, at the tool-access gate with the chart's policy in a real OPA. The TLS server name and the Host header can name two hosts, and the request is checked on each, with that host's grants: each host's grants decide there, and the strictest outcome stands. A call that asks on both hosts is refused, since one approval answers one Connection's ask. A TLS request without a server name is refused with the restart's retry while the Agent holds a grant. With Sentry off the same requests are decided as before Sentry. One answer for the switch decides a request: the gate's read, which the policy takes from the question rather than from its pushed data, and a read that fails refuses the request rather than deciding it as with Sentry off.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Connection, GrantToolAccess } from "api-server-api";
import {
  createToolAccessGate,
  type ToolAccessGateInput,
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
} from "../helpers/opa.js";
import { createSentryAgents } from "../../modules/agents/services/sentry-agents.js";

const FIRST = "mcp.first.example";
const SECOND = "mcp.second.example";
const GENERAL = "C0123456789";
const OTHER = "C0999999999";
const READ = "slack_read_channel";

const templates = createConnectionTemplateRegistry(
  buildCatalog({ slack: { clientId: "slack-client", clientSecret: "shh" } }),
);
const slack = templates.get("slack")!;
const templateOf = (templateId: string): ToolAccessTemplate | undefined =>
  templateId === "slack" ? slack : undefined;

/* UNIT_BOUNDARY_DESCRIPTION: a grant of a Slack Connection whose MCP server is on `host`, with its tool access and channel limit. */
function grantOf(
  id: string,
  host: string,
  toolAccess: GrantToolAccess,
  channels: readonly string[] | null = null,
): AnsweredGrant {
  const connection = {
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
        host,
        headerName: "Authorization",
        valueFormat: "Bearer {value}",
      },
      { kind: "mcp-entry", name: id, url: `https://${host}/mcp` },
    ],
  } as unknown as Connection;
  return { connection, toolAccess, channels, answers: [] };
}

const access = (
  read: GrantToolAccess["read"],
  overrides: GrantToolAccess["overrides"] = {},
): GrantToolAccess => ({ read, write: "allow", overrides });

let opa: RunningOpa;
beforeAll(async () => {
  opa = await startOpa();
});
afterAll(async () => {
  await opa.stop();
});

/* UNIT_BOUNDARY_DESCRIPTION: the gate of agent-1 holding `grants`, with Sentry on or off. */
function gateOf(grants: readonly AnsweredGrant[], sentry: boolean) {
  const opts = sentry ? { everyGrant: true } : {};
  return createToolAccessGate({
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
      ...companyDataOf({ rules: [], sentryAgents: sentry ? ["agent-1"] : [] }),
    })),
    people: { of: async () => [] },
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: one read of a channel by agent-1, sent over TLS with the server name `tlsHost` (null: none) and the Host header `host`. */
function readOf(
  names: { tlsHost: string | null; host: string },
  channel = GENERAL,
): ToolAccessGateInput {
  return {
    agentId: "agent-1",
    identity: { ownerSub: "user-1", agentId: "agent-1" } as never,
    via: undefined,
    host: names.host,
    tls: true,
    tlsHost: names.tlsHost,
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
          params: { name: READ, arguments: { channel_id: channel } },
        }),
      ),
    },
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the read of `readOf`, decided with Sentry on or off; the outcome in short: "pass <Connections>", "hold <Connection>" or "refuse <text>". */
async function check(
  grants: readonly AnsweredGrant[],
  sentry: boolean,
  names: { tlsHost: string | null; host: string },
  channel = GENERAL,
): Promise<string> {
  const outcome: ToolAccessGateOutcome = await gateOf(grants, sentry).check(
    readOf(names, channel),
  );
  if (outcome.kind === "hold")
    return `hold ${outcome.toolCall.connection.connectionId}`;
  if (outcome.kind === "pass") return `pass ${outcome.connectionIds.join(",")}`;
  const body = outcome.response.body;
  return `refuse ${body.startsWith("{") ? (JSON.parse(body).error.message as string) : body}`;
}

const open = grantOf("a", FIRST, access("allow"));
const TWO_HOSTS = { tlsHost: FIRST, host: SECOND };

describe("the hosts a request names, for an Agent with Sentry on", () => {
  // TEST_SCENARIO: A allows everything on the first host; B, on the second, blocks the read. A request whose TLS server name is the first host and whose Host header is the second is refused for B, with Sentry on as with it off.
  it("refuses where the Host header's grant blocks the call", async () => {
    const grants = [open, grantOf("b", SECOND, access("block"))];
    const on = await check(grants, true, TWO_HOSTS);
    expect(on).toContain('"b-name"');
    expect(on).toContain("is blocked");
    expect(on).toBe(await check(grants, false, TWO_HOSTS));
  });

  // TEST_SCENARIO: B, on the second host, asks before every read. The same two names hold the read for B, with Sentry on as with it off.
  it("holds where the Host header's grant asks", async () => {
    const grants = [open, grantOf("b", SECOND, access("ask"))];
    expect(await check(grants, true, TWO_HOSTS)).toBe("hold b");
    expect(await check(grants, false, TWO_HOSTS)).toBe("hold b");
  });

  // TEST_SCENARIO: A on the first host and B on the second both ask before every read. With Sentry on the read is refused, naming both Connections, and a release of it with an approval is refused too; with Sentry off it is held for A, the TLS server name's grant, as before Sentry.
  it("refuses a call that asks on both hosts, since one approval answers one", async () => {
    const grants = [
      grantOf("a", FIRST, access("ask")),
      grantOf("b", SECOND, access("ask")),
    ];
    const on = await check(grants, true, TWO_HOSTS);
    expect(on).toMatch(/^refuse /);
    expect(on).toContain('"a-name"');
    expect(on).toContain('"b-name"');
    expect(on).toContain("One approval answers one Connection");
    expect(
      await gateOf(grants, true).stillHeld({
        agentId: "agent-1",
        connectionIds: ["a"],
        input: readOf(TWO_HOSTS),
        toolCallApproved: true,
      }),
    ).toBe(false);
    expect(await check(grants, false, TWO_HOSTS)).toBe("hold a");
    expect(await check(grants, true, { tlsHost: FIRST, host: FIRST })).toBe(
      "hold a",
    );
  });

  // TEST_SCENARIO: B, on the second host, allows reads of one picked channel only. A read of another channel under the same two names is refused by B's channel limit, with Sentry on as with it off.
  it("refuses a read the Host header's channel limit does not allow", async () => {
    const grants = [open, grantOf("b", SECOND, access("allow"), [GENERAL])];
    const on = await check(grants, true, TWO_HOSTS, OTHER);
    expect(on).toContain("lets this agent read only");
    expect(on).toBe(await check(grants, false, TWO_HOSTS, OTHER));
  });

  // TEST_SCENARIO: A on the first host and B on the second both allow the read. The request passes and names both Connections, which the gate checks again before it releases the request.
  it("passes with the Connections of both hosts when both allow", async () => {
    const grants = [open, grantOf("b", SECOND, access("allow"))];
    expect(await check(grants, true, TWO_HOSTS)).toBe("pass a,b");
  });

  // TEST_SCENARIO: the TLS server name is the second host, whose grant B blocks, and the Host header the first, whose grant A allows everything: refused for B, so the order of the names does not matter.
  it("refuses whichever of the two names the blocking grant is on", async () => {
    const grants = [open, grantOf("b", SECOND, access("block"))];
    const on = await check(grants, true, { tlsHost: SECOND, host: FIRST });
    expect(on).toContain('"b-name"');
    expect(on).toContain("is blocked");
  });

  // TEST_SCENARIO: a TLS request with no server name and the Host header of the first host, where A allows everything: refused with the restart's retry while the Agent holds a grant. With Sentry off, A limits nothing and the request passes, as before Sentry; B's block on another host makes it refused there too.
  it("refuses a TLS request without a server name", async () => {
    const unnamed = { tlsHost: null, host: FIRST };
    const on = await check([open], true, unnamed);
    expect(on).toMatch(/^refuse .*retry/i);
    expect(await check([open], false, unnamed)).toBe("pass ");
    const grants = [open, grantOf("b", SECOND, access("block"))];
    expect(await check(grants, true, unnamed)).toBe(
      await check(grants, false, unnamed),
    );
  });
});

/* UNIT_BOUNDARY_DESCRIPTION: a company restrict on reads of the first host that nobody behind agent-1 meets (it acts for nobody here). */
const RESTRICT = {
  id: "r-1",
  kind: "restrict" as const,
  text: "Only auditors read the first workspace.",
  operations: [{ host: FIRST, tool: READ, operation: null }],
  roles: ["auditor"],
  agents: [],
};

/* UNIT_BOUNDARY_DESCRIPTION: the gate of agent-1 holding `grants`, whose switch answer for the request is `sentry`, while the policy's pushed data lists the Agents of `pushed` as having Sentry on, under RESTRICT. */
function gateAnswering(
  grants: readonly AnsweredGrant[],
  sentry: boolean,
  pushed: readonly string[],
) {
  const opts = sentry ? { everyGrant: true } : {};
  return createToolAccessGate({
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
      ...companyDataOf({ rules: [RESTRICT], sentryAgents: pushed }),
    })),
    people: { of: async () => [] },
  });
}

describe("one answer for the Sentry switch in a request", () => {
  // TEST_SCENARIO: agent-1 is a sub-agent with no switch of its own, and the read of its launcher fails. The gate's read of the switch rejects, so the check rejects and the ext_authz server refuses the request; it is not decided as with Sentry off.
  it("refuses when the read of the launcher fails, rather than deciding as Sentry off", async () => {
    const switches = new Map([["agent-1", false]]);
    const sentryAgents = createSentryAgents({
      enabled: true,
      agents: {
        get: async (id) => {
          if (id === "launcher") throw new Error("the store did not answer");
          return switches.has(id)
            ? { spec: { sentry: switches.get(id) } }
            : null;
        },
        list: async () => [],
      },
      parents: {
        parentsOf: async (ids) =>
          new Map(ids.includes("agent-1") ? [["agent-1", "launcher"]] : []),
      },
    });
    const grants = [open];
    const gate = createToolAccessGate({
      connections: {
        forAgent: async (agentId) => {
          const sentry = await sentryAgents.has(agentId);
          const opts = sentry ? { everyGrant: true } : {};
          return {
            limiting: (r) => toolAccessFor(grants, templateOf, r, opts),
            held: () => heldToolAccess(grants, templateOf, opts),
            granted: (id) => grants.some((grant) => grant.connection.id === id),
            sentry,
          };
        },
      },
      decisions: opaDecisionsOf(opa, () => ({
        ...toolAccessDataOfGrants({ "agent-1": grants }, templateOf),
        ...companyDataOf({ rules: [RESTRICT], sentryAgents: ["agent-1"] }),
      })),
      people: { of: async () => [] },
    });
    await expect(
      gate.check(readOf({ tlsHost: FIRST, host: FIRST })),
    ).rejects.toThrow("the store did not answer");
  });

  // TEST_SCENARIO: the gate read Sentry on for agent-1 while the policy's pushed data does not list it yet. The policy decides by the gate's answer: RESTRICT, which nobody behind the call meets, refuses the read, as with the data listing the Agent.
  it("decides by the gate's answer when the pushed data does not list the Agent", async () => {
    const names = { tlsHost: FIRST, host: FIRST };
    const listed = await gateAnswering([open], true, ["agent-1"]).check(
      readOf(names),
    );
    const unlisted = await gateAnswering([open], true, []).check(readOf(names));
    expect(listed.kind).toBe("refuse");
    expect(unlisted).toEqual(listed);
  });

  // TEST_SCENARIO: the gate read Sentry off for agent-1 while the pushed data still lists it. The policy decides by the gate's answer, as for an Agent with Sentry off: B asks, and RESTRICT does not refuse the read.
  it("decides by the gate's answer when the pushed data still lists the Agent", async () => {
    const asks = [grantOf("b", FIRST, access("ask"))];
    const names = { tlsHost: FIRST, host: FIRST };
    const listed = await gateAnswering(asks, false, ["agent-1"]).check(
      readOf(names),
    );
    expect(listed).toEqual(
      await gateAnswering(asks, false, []).check(readOf(names)),
    );
    expect(listed.kind).toBe("hold");
  });
});
