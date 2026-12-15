// TEST_OVERVIEW: a channel-limited grant that the tool-access policy's data cannot hold on the host the request goes to, at the tool-access gate with the chart's policy in a real OPA. The policy's data holds a Connection only on its own MCP server's host, once for the whole install, while the channel limit places a limited grant on its Template's MCP host when the Connection has no server of its own, on every host when the Template names none either, and on both hosts when they differ. On a read of one of its picked channels such a grant keeps its own tool rule, decided in the api-server; the stricter rule wins, and of two equally strict rules the grant first in order. Every grant the policy sees on the host is still decided by the policy. A second Agent that holds the same Connection without a limit is decided as if the limited grant were not there. Such a grant with rules for single operations of the called tool refuses the call, since only the policy reads those rules; a seen grant with the same rules is decided by the policy. Each expected value is the outcome of the gate before the tool-access policy, for the same grants and request.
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
  type GrantedConnection,
  type ToolAccessTemplate,
} from "../../modules/connections/domain/tool-access.js";
import {
  opaDecisionsOf,
  startOpa,
  toolAccessDataOfGrants,
  type RunningOpa,
} from "../helpers/opa.js";

const SLACK = "mcp.slack.com";
const OTHER = "mcp.other.example";
const GENERAL = "C0123456789";

const templates = createConnectionTemplateRegistry(
  buildCatalog({ slack: { clientId: "slack-client", clientSecret: "shh" } }),
);
const slack = templates.get("slack")!;
const slackNoHost = {
  ...slack,
  contributions: slack.contributions.filter((c) => c.kind !== "mcp-entry"),
} as ToolAccessTemplate;
const templateOf = (templateId: string): ToolAccessTemplate | undefined =>
  templateId === "slack"
    ? slack
    : templateId === "slack-no-host"
      ? slackNoHost
      : undefined;

const accessOf = (rule: ToolRule): GrantToolAccess => ({
  read: rule,
  write: rule,
  overrides: {},
});

function grantOf(
  id: string,
  opts: {
    rule: ToolRule;
    channels?: readonly string[];
    server?: string;
    inject?: string;
    templateId?: string;
  },
): GrantedConnection {
  const inject = opts.inject ?? opts.server ?? SLACK;
  const connection = {
    id,
    ownerId: "user-1",
    templateId: opts.templateId ?? "slack",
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
        host: inject,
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
    toolAccess: accessOf(opts.rule),
    channels: opts.channels ?? null,
  };
}

let opa: RunningOpa;
beforeAll(async () => {
  opa = await startOpa();
});
afterAll(async () => {
  await opa.stop();
});

async function check(
  own: GrantedConnection[],
  request: {
    host: string;
    named?: string;
    channel?: string;
    batch?: readonly { name: string; channel: string }[];
  },
  others: Record<string, GrantedConnection[]> = {},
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
      toolAccessDataOfGrants({ "agent-1": own, ...others }, templateOf),
    ),
    people: { of: async () => [] },
  });
  const outcome: ToolAccessGateOutcome = await gate.check({
    agentId: "agent-1",
    identity: { ownerSub: "user-1", agentId: "agent-1" } as never,
    via: undefined,
    host: request.host,
    tls: true,
    tlsHost: request.host,
    method: "POST",
    path: "/mcp",
    connectionId: request.named ?? null,
    body: {
      sent: true,
      partial: false,
      bytes: new TextEncoder().encode(
        JSON.stringify(
          request.batch
            ? request.batch.map((call, index) => ({
                jsonrpc: "2.0",
                id: index + 1,
                method: "tools/call",
                params: {
                  name: call.name,
                  arguments: { channel_id: call.channel },
                },
              }))
            : {
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: {
                  name: "slack_read_channel",
                  arguments: { channel_id: request.channel ?? GENERAL },
                },
              },
        ),
      ),
    },
  });
  if (outcome.kind === "hold")
    return `hold ${outcome.toolCall.connection.connectionId}`;
  if (outcome.kind === "pass") return `pass ${outcome.connectionIds.join(",")}`;
  const answer = JSON.parse(outcome.response.body) as
    { error: { message: string } } | { error: { message: string } }[];
  const message = (Array.isArray(answer) ? answer[0]! : answer).error.message;
  const connection =
    /on the Connection "([^"]+)"|the Connection "([^"]+)"/.exec(message);
  const kind = message.includes("could not decide")
    ? "undecided"
    : message.includes("rules for single operations")
      ? "operation-rules"
      : message.includes("picked")
        ? "channel-limit"
        : message.includes("is blocked")
          ? "blocked"
          : "other";
  return `refuse ${kind} ${connection?.[1] ?? connection?.[2] ?? ""}`;
}

const allowAll = (host = SLACK) =>
  grantOf("a", { rule: "allow", server: host });

describe("a channel-limited grant with no MCP server of its own, on its Template's host", () => {
  // TEST_SCENARIO: an allow-all MCP grant A beside a header-only grant C limited to the picked channel, and a picked-channel read naming no Connection. The policy sees only A on the Slack host; C's own rule must still decide, as the channel limit places C there.
  it("keeps the limited grant's own rule beside a grant the policy sees", async () => {
    const c = (rule: ToolRule) =>
      grantOf("c", { rule, channels: [GENERAL], inject: SLACK });
    expect(await check([allowAll(), c("block")], { host: SLACK })).toBe(
      "refuse blocked c-name",
    );
    expect(await check([allowAll(), c("ask")], { host: SLACK })).toBe("hold c");
    expect(await check([allowAll(), c("allow")], { host: SLACK })).toBe(
      "pass c",
    );
  });

  // TEST_SCENARIO: the limited grant is the only grant on the host, so the policy sees nothing there and is not asked; the grant's own rule decides, unnamed and named.
  it("decides a limited grant alone without the policy", async () => {
    const c = (rule: ToolRule) =>
      grantOf("c", { rule, channels: [GENERAL], inject: SLACK });
    expect(await check([c("ask")], { host: SLACK })).toBe("hold c");
    expect(await check([c("allow")], { host: SLACK, named: "c" })).toBe(
      "pass c",
    );
    expect(await check([c("block")], { host: SLACK, named: "c" })).toBe(
      "refuse blocked c-name",
    );
  });

  // TEST_SCENARIO: A and the limited C both ask. The hold goes to the grant first in order, whichever of the two decides it.
  it("breaks a tie by the order of the grants", async () => {
    const a = grantOf("a", { rule: "ask", server: SLACK });
    const c = grantOf("c", { rule: "ask", channels: [GENERAL], inject: SLACK });
    expect(await check([c, a], { host: SLACK })).toBe("hold c");
    expect(await check([a, c], { host: SLACK })).toBe("hold a");
  });

  // TEST_SCENARIO: a read of a channel the owner did not pick is still refused under the channel limit before anything else.
  it("refuses an unpicked channel under the limit", async () => {
    const c = grantOf("c", {
      rule: "allow",
      channels: [GENERAL],
      inject: SLACK,
    });
    expect(
      await check([allowAll(), c], { host: SLACK, channel: "C9999999999" }),
    ).toBe("refuse channel-limit c-name");
  });
});

describe("a channel-limited grant with no server and a Template that names no MCP host", () => {
  // TEST_SCENARIO: nothing places the limited grant, so it limits every host; on another host beside an allow-all MCP grant there, its own rule still decides.
  it("keeps the limited grant's own rule on every host", async () => {
    const c = (rule: ToolRule) =>
      grantOf("c", {
        rule,
        channels: [GENERAL],
        inject: SLACK,
        templateId: "slack-no-host",
      });
    expect(await check([allowAll(OTHER), c("block")], { host: OTHER })).toBe(
      "refuse blocked c-name",
    );
    expect(
      await check([allowAll(OTHER), c("ask")], { host: OTHER, named: "a" }),
    ).toBe("hold a");
    expect(await check([c("ask")], { host: SLACK })).toBe("hold c");
  });
});

describe("a channel-limited grant whose own server differs from its Template's host", () => {
  // TEST_SCENARIO: C's own MCP server is on another host, and its Template names the Slack host, so the channel limit places it on both. On the Slack host the policy does not see C and its own rule decides; on its own server's host the policy sees C and decides.
  it("keeps its own rule on the Template's host and asks the policy on its own", async () => {
    const c = grantOf("c", { rule: "ask", channels: [GENERAL], server: OTHER });
    expect(await check([allowAll(SLACK), c], { host: SLACK })).toBe("hold c");
    expect(await check([allowAll(OTHER), c], { host: OTHER })).toBe("hold c");
    expect(await check([allowAll(SLACK), c], { host: SLACK, named: "a" })).toBe(
      "hold a",
    );
  });
});

describe("two Agents sharing one Connection", () => {
  // TEST_SCENARIO: the pushed data holds the header-only Connection C for the whole install. This Agent holds C limited; another holds it without a limit. This Agent's limited grant keeps its own rule.
  it("keeps the limited holder's own rule", async () => {
    const other = {
      "agent-2": [grantOf("c", { rule: "block", inject: SLACK })],
    };
    const c = grantOf("c", { rule: "ask", channels: [GENERAL], inject: SLACK });
    expect(await check([allowAll(), c], { host: SLACK }, other)).toBe("hold c");
  });

  // TEST_SCENARIO: this Agent holds C without a limit beside an asking MCP grant A, and another Agent holds C limited. Nothing places this Agent's C on the Slack host, so its block does not count; naming C holds the call for C, whose credential the request carries.
  it("leaves an unlimited holder's grant to the policy", async () => {
    const other = {
      "agent-2": [
        grantOf("c", { rule: "allow", channels: [GENERAL], inject: SLACK }),
      ],
    };
    const own = [
      grantOf("c", { rule: "block", inject: SLACK }),
      grantOf("a", { rule: "ask", server: SLACK }),
    ];
    expect(await check(own, { host: SLACK }, other)).toBe("hold a");
    expect(await check(own, { host: SLACK, named: "c" }, other)).toBe("hold c");
  });
});

describe("a channel-limited grant the policy cannot see, with rules for single operations", () => {
  const c = (
    operations: GrantToolAccess["operations"],
    opts: { server?: string; templateId?: string } = {},
  ): GrantedConnection => {
    const grant = grantOf("c", {
      rule: "allow",
      channels: [GENERAL],
      inject: SLACK,
      ...opts,
    });
    return { ...grant, toolAccess: { ...accessOf("allow"), operations } };
  };

  // TEST_SCENARIO: C is unseen on the Slack host (no server of its own) and has a rule for one operation of the read tool, block or allow. Either way a picked read of that tool is refused with the reason, beside an allow-all grant A the policy sees and alone, named or not; a rule for an operation of another tool does not refuse it.
  it("refuses a call of a tool with rules per operation and says why", async () => {
    for (const rule of ["block", "allow"] as const) {
      const ruled = c({ slack_read_channel: { history: rule } });
      expect(await check([allowAll(), ruled], { host: SLACK })).toBe(
        "refuse operation-rules c-name",
      );
      expect(await check([ruled], { host: SLACK, named: "c" })).toBe(
        "refuse operation-rules c-name",
      );
    }
    const other = c({ slack_post_message: { thread: "block" } });
    expect(await check([allowAll(), other], { host: SLACK })).toBe("pass c");
  });

  // TEST_SCENARIO: with its own server on the Slack host, the policy sees C there and decides its rules per operation (a read of no operation takes the strictest of them). With its own server on another host, the policy cannot see C on the Slack host, where the channel limit still places it, and the same rules refuse the call.
  it("leaves the same grant to the policy where the policy sees it", async () => {
    const operations = { slack_read_channel: { history: "block" as const } };
    const seen = c(operations, { server: SLACK });
    expect(await check([seen], { host: SLACK })).toBe("refuse blocked c-name");
    const elsewhere = c(operations, { server: OTHER });
    expect(await check([allowAll(SLACK), elsewhere], { host: SLACK })).toBe(
      "refuse operation-rules c-name",
    );
  });

  // TEST_SCENARIO: a batch of an unpicked-channel read and a picked read of the ruled tool: the channel limit's refusal comes first.
  it("refuses under the channel limit first in a batch", async () => {
    const ruled = c({ slack_read_channel: { history: "block" } });
    expect(
      await check([allowAll(), ruled], {
        host: SLACK,
        batch: [
          { name: "slack_read_channel", channel: GENERAL },
          { name: "slack_read_channel", channel: "C9999999999" },
        ],
      }),
    ).toBe("refuse channel-limit c-name");
  });
});
