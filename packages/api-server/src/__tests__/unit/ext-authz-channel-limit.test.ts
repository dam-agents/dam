// TEST_OVERVIEW: a grant its owner limited to some Slack channels, at the tool-access gate. Only a tool call that reads one of those channels, by its id, gets the grant's rule; every other tool call is refused under the channel limit, and so is every resources or prompts request of the host, while initialize, tools/list and ping pass. A channel named rather than identified, an argument that is missing, not a string or a list, a search tool, a write tool and a tool nobody listed are all refused. A batch that holds one such call is refused whole. A second, unlimited Slack Connection on the same host does not lift the limit.
import { describe, expect, it } from "vitest";
import type { Connection, GrantToolAccess } from "api-server-api";
import {
  createToolAccessGate,
  type ToolAccessGateOutcome,
  type ToolAccessGateInput,
} from "../../modules/approvals/services/tool-access-gate.js";
import type { ModelCallBody } from "../../modules/approvals/services/web-search-gate.js";
import {
  heldToolAccess,
  toolAccessFor,
  type GrantedConnection,
  type ToolAccessTemplate,
} from "../../modules/connections/domain/tool-access.js";

const HOST = "mcp.slack.com";
const GENERAL = "C0123456789";
const RANDOM = "C9876543210";

const SLACK_TEMPLATE: ToolAccessTemplate = {
  toolAccess: {
    readTools: [
      "slack_search_public",
      "slack_read_channel",
      "slack_read_thread",
    ],
    channelReads: {
      slack_read_channel: "channel_id",
      slack_read_thread: "channel_id",
    },
  },
  defaultToolMode: "read-only",
};

const READ_ONLY: GrantToolAccess = {
  read: "allow",
  write: "block",
  overrides: {},
};

function grantOf(
  id: string,
  channels: readonly string[] | null,
  access: GrantToolAccess | null = null,
): GrantedConnection {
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
        host: HOST,
        headerName: "Authorization",
        valueFormat: "Bearer {value}",
      },
      { kind: "mcp-entry", name: id, url: `https://${HOST}/mcp` },
    ],
  } as unknown as Connection;
  return { connection, toolAccess: access, channels };
}

function bodyOf(value: unknown): ModelCallBody {
  return {
    sent: true,
    partial: false,
    bytes: new TextEncoder().encode(JSON.stringify(value)),
  };
}

function toolCall(
  name: unknown,
  id: number | string = 1,
  args?: unknown,
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, ...(args === undefined ? {} : { arguments: args }) },
  };
}

function gateFor(granted: readonly GrantedConnection[]) {
  const gate = createToolAccessGate({
    connections: {
      forAgent: async () => ({
        limiting: (request) =>
          toolAccessFor(
            granted,
            (id) => (id === "slack" ? SLACK_TEMPLATE : undefined),
            request,
          ),
        held: () =>
          heldToolAccess(granted, (id) =>
            id === "slack" ? SLACK_TEMPLATE : undefined,
          ),
        granted: (connectionId) =>
          granted.some((grant) => grant.connection.id === connectionId),
      }),
    },
  });
  return (
    body: ModelCallBody | undefined,
    opts: Partial<ToolAccessGateInput> = {},
  ): Promise<ToolAccessGateOutcome> =>
    gate.check({
      agentId: "agent-1",
      identity: { ownerSub: "user-1", agentId: "agent-1" } as never,
      via: undefined,
      host: HOST,
      tls: true,
      tlsHost: HOST,
      method: "POST",
      path: "/mcp",
      connectionId: "conn-slack",
      body,
      ...opts,
    });
}

function refused(outcome: ToolAccessGateOutcome) {
  if (outcome.kind !== "refuse")
    throw new Error(`not refused: ${outcome.kind}`);
  return outcome.response;
}

const limited = () => gateFor([grantOf("conn-slack", [GENERAL])]);

describe("a grant limited to some Slack channels", () => {
  // TEST_SCENARIO: the agent reads a channel the owner picked. The call is a channel read of one of the limit's ids, so it gets the grant's rule and goes on to the gate's other checks.
  it("passes a read of a picked channel", async () => {
    expect(
      await limited()(
        bodyOf(toolCall("slack_read_channel", 1, { channel_id: GENERAL })),
      ),
    ).toEqual({ kind: "pass", connectionIds: ["conn-slack"] });
    expect(
      await limited()(
        bodyOf(toolCall("slack_read_thread", 2, { channel_id: GENERAL })),
      ),
    ).toEqual({ kind: "pass", connectionIds: ["conn-slack"] });
  });

  // TEST_SCENARIO: the agent reads another channel, which the owner did not pick. The call must not leave, and the answer has to say why: it names the Connection and says the owner picks the channels.
  it("refuses a read of another channel with an error the agent can read", async () => {
    const response = refused(
      await limited()(
        bodyOf(toolCall("slack_read_channel", 7, { channel_id: RANDOM })),
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers["x-platform-refusal"]).toBe(
      "connection-tool-access",
    );
    const answer = JSON.parse(response.body);
    expect(answer).toMatchObject({ jsonrpc: "2.0", id: 7 });
    expect(answer.error.message).toContain(
      'the Connection "conn-slack-name" lets this agent read only the Slack channels its owner picked',
    );
    expect(answer.error.message).toContain('"slack_read_channel"');
    expect(answer.error.message).toContain("egress gateway");
  });

  // TEST_SCENARIO: a channel limit stores ids, so an argument that is not an id in the limit cannot be one: a channel named as people write it, a list of ids, a number, a missing argument or no arguments at all. Each call is refused rather than read as something else.
  it("refuses an argument that is no id in the limit", async () => {
    const send = limited();
    for (const args of [
      { channel_id: "#general" },
      { channel_id: [GENERAL] },
      { channel_id: 42 },
      { channel_id: GENERAL.toLowerCase() },
      {},
      undefined,
    ]) {
      const command = toolCall("slack_read_channel", 3, args);
      if (args === undefined) delete command.params;
      const outcome = await send(bodyOf(command));
      expect(outcome.kind).toBe("refuse");
    }
    const args = toolCall("slack_read_channel", 4);
    (args.params as Record<string, unknown>).arguments = null;
    expect((await send(bodyOf(args))).kind).toBe("refuse");
  });

  // TEST_SCENARIO: the grant's read list holds search tools too, and a search reads every channel there is. A limit names channels, so a search is not a read of one of them and is refused, as is a write tool and any tool the Template does not name as a channel read.
  it("refuses a search, a write and an unknown tool", async () => {
    const send = limited();
    for (const name of [
      "slack_search_public",
      "slack_search_public_and_private",
      "slack_post_message",
      "slack_never_listed",
      "constructor",
      "__proto__",
    ])
      expect(
        (await send(bodyOf(toolCall(name, 1, { channel_id: GENERAL })))).kind,
      ).toBe("refuse");
  });

  // TEST_SCENARIO: one POST carries a batch with one channel read of a picked channel and one of another. No part of the body is sent, so every request of the batch with an id gets the error, as an array.
  it("refuses a whole batch that holds one call outside the limit", async () => {
    const response = refused(
      await limited()(
        bodyOf([
          toolCall("slack_read_channel", 1, { channel_id: GENERAL }),
          toolCall("slack_read_channel", 2, { channel_id: RANDOM }),
          { jsonrpc: "2.0", method: "notifications/initialized" },
        ]),
      ),
    );
    const answers = JSON.parse(response.body);
    expect(answers.map((a: { id: number }) => a.id)).toEqual([1, 2]);
    expect(answers[0].error.message).toContain("No request of this batch");
  });

  // TEST_SCENARIO: the MCP server can also answer a resource or a prompt request, which is not a tool call the gate rules on, so a limited grant refuses those requests instead of sending them. The batch shape is kept, and the connection's own requests that call no tool still pass.
  it("refuses resources and prompts requests and passes the rest", async () => {
    const send = limited();
    for (const method of ["resources/read", "prompts/get"]) {
      const response = refused(
        await send(bodyOf({ jsonrpc: "2.0", id: 5, method, params: {} })),
      );
      expect(JSON.parse(response.body).error.message).toContain(`"${method}"`);
    }
    const batch = refused(
      await send(
        bodyOf([
          { jsonrpc: "2.0", id: 6, method: "resources/list" },
          toolCall("slack_read_channel", 7, { channel_id: GENERAL }),
        ]),
      ),
    );
    expect(JSON.parse(batch.body).map((a: { id: number }) => a.id)).toEqual([
      6, 7,
    ]);

    for (const method of ["initialize", "tools/list", "ping"]) {
      expect((await send(bodyOf({ jsonrpc: "2.0", id: 1, method }))).kind).toBe(
        "pass",
      );
    }
    expect(
      (
        await send(
          bodyOf({ jsonrpc: "2.0", method: "notifications/initialized" }),
        )
      ).kind,
    ).toBe("pass");
  });

  // TEST_SCENARIO: the agent holds a second Slack Connection on the same host, which has no channel limit and allows every tool. The limit of the first grant still holds, also for a request that names the second Connection: a second credential on the host must not lift the first one's limit.
  it("does not let a second unlimited grant on the host lift the limit", async () => {
    const send = gateFor([
      grantOf("conn-slack", [GENERAL]),
      grantOf("conn-open", null, {
        read: "allow",
        write: "allow",
        overrides: {},
      }),
    ]);
    const response = refused(
      await send(
        bodyOf(toolCall("slack_read_channel", 1, { channel_id: RANDOM })),
        { connectionId: "conn-open" },
      ),
    );
    expect(JSON.parse(response.body).error.message).toContain(
      "conn-slack-name",
    );
    expect(
      (
        await send(
          bodyOf(toolCall("slack_read_channel", 2, { channel_id: GENERAL })),
          { connectionId: "conn-open" },
        )
      ).kind,
    ).toBe("pass");
  });

  // TEST_SCENARIO: a grant with no channel limit is what it was before the limit existed: the grant's own rule decides, so a read tool passes and a search is allowed, and nothing checks which channel a call names.
  it("leaves a grant with no channel limit alone", async () => {
    const send = gateFor([grantOf("conn-slack", null, READ_ONLY)]);
    expect((await send(bodyOf(toolCall("slack_search_public")))).kind).toBe(
      "pass",
    );
    expect(
      (
        await send(
          bodyOf({
            jsonrpc: "2.0",
            id: 3,
            method: "resources/read",
            params: {},
          }),
        )
      ).kind,
    ).toBe("pass");
  });
});
