// TEST_OVERVIEW: an Ask once rule of a channel-limited grant that the tool-access policy cannot see on the host a request goes to, at the tool-access gate with the chart's policy in a real OPA. The api-server decides such a grant by its own tool rule and does not read remembered answers, so an Ask once rule there asks every time, as Ask always does: the hold names no Ask once rule, so nothing is remembered for it and its card does not say the answer will be remembered. An answer the grant has where the policy sees it is followed there and not on the host where the policy cannot see the grant. Where a seen Ask once rule and the unseen one tie, the grant first in order is held, and only a seen rule's answer is remembered.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Connection, GrantToolAccess } from "api-server-api";
import {
  createToolAccessGate,
  type ToolAccessGateOutcome,
} from "../../modules/approvals/services/tool-access-gate.js";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import {
  heldToolAccess,
  toolAccessFor,
} from "../../modules/connections/domain/tool-access.js";
import {
  opaDecisionsOf,
  startOpa,
  testRuleIdOf,
  toolAccessDataOfGrants,
  type AnsweredGrant,
  type RunningOpa,
  type TestToolAnswer,
} from "../helpers/opa.js";

const SLACK = "mcp.slack.com";
const OTHER = "mcp.other.example";
const GENERAL = "C0123456789";
const READ = "slack_read_channel";

const templates = createConnectionTemplateRegistry(
  buildCatalog({ slack: { clientId: "slack-client", clientSecret: "shh" } }),
);
const slack = templates.get("slack")!;
const templateOf = (templateId: string) =>
  templateId === "slack" ? slack : undefined;

const askOnce: GrantToolAccess = {
  read: "allow",
  write: "allow",
  overrides: { [READ]: "ask_once" },
};

function grantOf(
  id: string,
  opts: {
    access: GrantToolAccess;
    channels?: readonly string[];
    server?: string;
    answers?: readonly TestToolAnswer[];
  },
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
        host: opts.server ?? SLACK,
        headerName: "Authorization",
        valueFormat: "Bearer {value}",
      },
      ...(opts.server
        ? [{ kind: "mcp-entry", name: id, url: `https://${opts.server}/mcp` }]
        : []),
    ],
  } as unknown as Connection;
  return {
    connection,
    toolAccess: opts.access,
    channels: opts.channels ?? null,
    answers: opts.answers ?? [],
  };
}

let opa: RunningOpa;
beforeAll(async () => {
  opa = await startOpa();
});
afterAll(async () => {
  await opa.stop();
});

/* UNIT_BOUNDARY_DESCRIPTION: the outcome of one picked-channel read by agent-1 on a host, with its grants and answers in the policy's data: "pass", "hold <Connection> [<Ask once rule ids>]", "refuse denied-before" or "refuse <other>". */
async function check(
  own: readonly AnsweredGrant[],
  host: string,
): Promise<string> {
  const gate = createToolAccessGate({
    connections: {
      forAgent: async () => ({
        limiting: (r) => toolAccessFor(own, templateOf, r),
        held: () => heldToolAccess(own, templateOf),
        granted: (id) => own.some((grant) => grant.connection.id === id),
      }),
    },
    decisions: opaDecisionsOf(opa, () =>
      toolAccessDataOfGrants({ "agent-1": own }, templateOf),
    ),
    people: { of: async () => [] },
  });
  const outcome: ToolAccessGateOutcome = await gate.check({
    agentId: "agent-1",
    identity: { ownerSub: "user-1", agentId: "agent-1" } as never,
    via: undefined,
    host,
    tls: true,
    tlsHost: host,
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
          params: { name: READ, arguments: { channel_id: GENERAL } },
        }),
      ),
    },
  });
  if (outcome.kind === "pass") return "pass";
  if (outcome.kind === "hold")
    return `hold ${outcome.toolCall.connection.connectionId} [${outcome.toolCall.askOnceRules.join(",")}]`;
  const message = JSON.parse(outcome.response.body).error.message as string;
  return message.includes("was denied before")
    ? "refuse denied-before"
    : `refuse ${message.slice(0, 60)}`;
}

const allowAll = (host: string) =>
  grantOf("a", {
    access: { read: "allow", write: "allow", overrides: {} },
    server: host,
  });

describe("an Ask once rule on a channel-limited grant the policy cannot see", () => {
  // TEST_SCENARIO: C has no MCP server of its own, so the channel limit places it on the Slack host, where the policy cannot see it; its read is Ask once. A picked read beside an allow-all grant the policy sees, and alone, is held for C and names no Ask once rule, every time.
  it("asks every time and remembers nothing", async () => {
    const c = grantOf("c", { access: askOnce, channels: [GENERAL] });
    for (let call = 0; call < 2; call += 1) {
      expect(await check([allowAll(SLACK), c], SLACK)).toBe("hold c []");
      expect(await check([c], SLACK)).toBe("hold c []");
    }
  });

  // TEST_SCENARIO: C's own MCP server is on another host, where the policy sees it, and its Template's host is the Slack host, where it does not. C's Ask once read has a remembered allow, then a remembered deny. On its own server's host the answer decides; on the Slack host the same rule still asks and names no rule.
  it("follows an answer only where the policy sees the grant", async () => {
    for (const [verdict, seen] of [
      ["allow", "pass"],
      ["deny", "refuse denied-before"],
    ] as const) {
      const c = grantOf("c", {
        access: askOnce,
        channels: [GENERAL],
        server: OTHER,
        answers: [{ rule: { tool: READ }, verdict }],
      });
      expect(await check([allowAll(OTHER), c], OTHER)).toBe(seen);
      expect(await check([allowAll(SLACK), c], SLACK)).toBe("hold c []");
    }
  });

  // TEST_SCENARIO: A, which the policy sees on the Slack host, and C, which it does not, both have an Ask once read. With A first, the hold goes to A and names A's rule only; once A's answer is an allow, the next read is held for C, naming no rule. With C first, the hold goes to C and names no rule, so A's answer is not remembered either.
  it("remembers only a seen rule's answer on a tie", async () => {
    const aRule = testRuleIdOf("agent-1", "a", { tool: READ });
    const a = (answers: readonly TestToolAnswer[] = []) =>
      grantOf("a", { access: askOnce, server: SLACK, answers });
    const c = grantOf("c", { access: askOnce, channels: [GENERAL] });
    expect(await check([a(), c], SLACK)).toBe(`hold a [${aRule}]`);
    expect(
      await check([a([{ rule: { tool: READ }, verdict: "allow" }]), c], SLACK),
    ).toBe("hold c []");
    expect(await check([c, a()], SLACK)).toBe("hold c []");
  });
});
