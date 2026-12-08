// TEST_OVERVIEW: a grant its owner limited to some Slack channels, at the tool-access gate. Only a tool call that reads one of those channels, by its id, gets the grant's rule; every other tool call is refused under the channel limit, and so is every JSON-RPC method other than initialize, ping, tools/list, tools/call and a notification, while a client's answer to the server passes. A channel named rather than identified, an argument that is missing, not a string or a list, a search tool, a write tool and a tool nobody listed are all refused, and so is a direct-message or user id. A batch that holds one such call is refused whole, and a refusal names at most five tools before it counts the rest. A second, unlimited Slack Connection on the same host does not lift the limit, and neither does a child's own unlimited grant over its parent's limit. A call held for approval is refused when the owner takes its channel away while it waits. A picked-channel read that the grant's own rule blocks gets the ordinary refusal, not the channel limit's.
import { describe, expect, it } from "vitest";
import type { Connection, GrantToolAccess } from "api-server-api";
import { createExtAuthzGate } from "../../modules/approvals/services/ext-authz-gate.js";
import {
  createToolAccessGate,
  type ToolAccessGateOutcome,
  type ToolAccessGateInput,
} from "../../modules/approvals/services/tool-access-gate.js";
import type { ModelCallBody } from "../../modules/approvals/services/web-search-gate.js";
import {
  makeFakeApprovalsBus,
  makeFakeApprovalsRepo,
  noToolCallLabels,
} from "../helpers/approvals-fakes.js";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import {
  ancestorLimitedGrants,
  heldToolAccess,
  toolAccessFor,
  type GrantedConnection,
  type ToolAccessTemplate,
} from "../../modules/connections/domain/tool-access.js";

const HOST = "mcp.slack.com";
const OTHER_HOST = "mcp.other.example";
const GENERAL = "C0123456789";
const RANDOM = "C9876543210";

const templates = createConnectionTemplateRegistry(
  buildCatalog({
    slack: { clientId: "slack-client", clientSecret: "shh" },
    github: { clientId: "Iv1.client", clientSecret: "shh" },
  }),
);
const templateOf = (templateId: string) => templates.get(templateId);

const ALLOW_ALL: GrantToolAccess = {
  read: "allow",
  write: "allow",
  overrides: {},
};

function grantOf(
  id: string,
  channels: readonly string[] | null,
  access: GrantToolAccess | null = null,
  host = HOST,
  templateId = "slack",
): GrantedConnection {
  const connection = {
    id,
    ownerId: "user-1",
    templateId,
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

function gateFor(
  granted: readonly GrantedConnection[],
  host = HOST,
  templatesFor: (
    templateId: string,
  ) => ToolAccessTemplate | null | undefined = templateOf,
) {
  const own = granted.filter((grant) => !grant.inherited);
  const gate = createToolAccessGate({
    connections: {
      forAgent: async () => ({
        limiting: (request) => toolAccessFor(granted, templatesFor, request),
        held: () => heldToolAccess(granted, templatesFor),
        granted: (connectionId) =>
          own.some((grant) => grant.connection.id === connectionId),
      }),
    },
  });
  const input = (
    body: ModelCallBody | undefined,
    opts: Partial<ToolAccessGateInput> = {},
  ): ToolAccessGateInput => ({
    agentId: "agent-1",
    identity: { ownerSub: "user-1", agentId: "agent-1" } as never,
    via: undefined,
    host,
    tls: true,
    tlsHost: host,
    method: "POST",
    path: "/mcp",
    connectionId: own[0]?.connection.id ?? null,
    body,
    ...opts,
  });
  return {
    send: (
      body: ModelCallBody | undefined,
      opts: Partial<ToolAccessGateInput> = {},
    ) => gate.check(input(body, opts)),
    stillHeld: (
      gateInput: ToolAccessGateInput,
      connectionIds = ["conn-slack"],
      toolCallApproved = false,
    ) =>
      gate.stillHeld({
        agentId: gateInput.agentId,
        connectionIds,
        input: gateInput,
        toolCallApproved,
      }),
    input,
  };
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
    const { send } = limited();
    expect(
      await send(
        bodyOf(toolCall("slack_read_channel", 1, { channel_id: GENERAL })),
      ),
    ).toEqual({ kind: "pass", connectionIds: ["conn-slack"] });
    expect(
      await send(
        bodyOf(toolCall("slack_read_thread", 2, { channel_id: GENERAL })),
      ),
    ).toEqual({ kind: "pass", connectionIds: ["conn-slack"] });
  });

  // TEST_SCENARIO: the agent reads another channel, which the owner did not pick. The call must not leave, and the answer has to say why: it names the Connection and says the owner picks the channels.
  it("refuses a read of another channel with an error the agent can read", async () => {
    const response = refused(
      await limited().send(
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

  // TEST_SCENARIO: a channel limit stores channel ids, so an argument that is not an id in the limit cannot be one: a channel named as people write it, a list of ids, a number, a missing argument or no arguments at all, and the id of a direct message or a person. Each call is refused rather than read as something else.
  it("refuses an argument that is no channel id in the limit", async () => {
    const { send } = limited();
    for (const args of [
      { channel_id: "#general" },
      { channel_id: [GENERAL] },
      { channel_id: 42 },
      { channel_id: GENERAL.toLowerCase() },
      { channel_id: "D0123456789" },
      { channel_id: "U0123456789" },
      {},
      undefined,
    ]) {
      const command = toolCall("slack_read_channel", 3, args);
      if (args === undefined) delete command.params;
      expect((await send(bodyOf(command))).kind).toBe("refuse");
    }
    const args = toolCall("slack_read_channel", 4);
    (args.params as Record<string, unknown>).arguments = null;
    expect((await send(bodyOf(args))).kind).toBe("refuse");
  });

  // TEST_SCENARIO: the grant's read list holds search tools too, and a search reads every channel there is, so naming a picked channel in the argument does not make it a read of that channel. A search is refused, as is a write tool and any tool the Template does not name as a channel read.
  it("refuses a search, a write and an unknown tool", async () => {
    const { send } = limited();
    for (const name of [
      "slack_search_public",
      "slack_search_public_and_private",
      "slack_search_channels",
      "slack_search_users",
      "slack_search_emojis",
      "slack_post_message",
      "slack_never_listed",
      "constructor",
      "__proto__",
    ])
      expect(
        (await send(bodyOf(toolCall(name, 1, { channel_id: GENERAL })))).kind,
      ).toBe("refuse");
  });

  // TEST_SCENARIO: the grant's own rule can block a tool on its own, such as an override on a picked-channel read. The block then comes from that override, not from the channel limit, so the refusal is the ordinary one and the channel text is not used.
  it("keeps an ordinary block of a picked-channel read ordinary", async () => {
    const { send } = gateFor([
      grantOf("conn-slack", [GENERAL], {
        read: "allow",
        write: "allow",
        overrides: { slack_read_channel: "block" },
      }),
    ]);
    const response = refused(
      await send(
        bodyOf(toolCall("slack_read_channel", 1, { channel_id: GENERAL })),
      ),
    );
    const message = JSON.parse(response.body).error.message;
    expect(message).toContain('the tool "slack_read_channel" is blocked');
    expect(message).not.toContain("channels its owner picked");
  });

  // TEST_SCENARIO: one POST carries a batch with one channel read of a picked channel and one of another. No part of the body is sent, so every request of the batch with an id gets the error, as an array.
  it("refuses a whole batch that holds one call outside the limit", async () => {
    const response = refused(
      await limited().send(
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

  // TEST_SCENARIO: Slack's MCP server offers more than tool calls: tasks, completions, resources and prompts. None of them is a read of one of the picked channels, so a limited grant sends only the methods an MCP client needs to work at all, and refuses the rest of a batch whole. A client's own answer to the server passes, and so do the method and notification calls of every session.
  it("refuses a method the limit does not send and passes the rest", async () => {
    const { send } = limited();
    for (const method of [
      "tasks/result",
      "completion/complete",
      "resources/read",
      "prompts/get",
      "unknown/method",
    ]) {
      const response = refused(
        await send(bodyOf({ jsonrpc: "2.0", id: 5, method, params: {} })),
      );
      expect(JSON.parse(response.body).error.message).toContain(`"${method}"`);
    }
    const batch = refused(
      await send(
        bodyOf([
          { jsonrpc: "2.0", id: 6, method: "unknown/method" },
          toolCall("slack_read_channel", 7, { channel_id: GENERAL }),
        ]),
      ),
    );
    expect(JSON.parse(batch.body).map((a: { id: number }) => a.id)).toEqual([
      6, 7,
    ]);

    for (const batchOf of [
      [
        { jsonrpc: "2.0", id: 8, method: "" },
        { jsonrpc: "2.0", id: 9, method: "resources/read" },
      ],
      [
        { jsonrpc: "2.0", id: 10, method: "  " },
        toolCall("slack_read_channel", 11, { channel_id: GENERAL }),
      ],
    ]) {
      const empty = refused(await send(bodyOf(batchOf)));
      expect(JSON.parse(empty.body).map((a: { id: number }) => a.id)).toEqual(
        batchOf.map((message) => message.id),
      );
    }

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
    expect(
      (
        await send(
          bodyOf({
            jsonrpc: "2.0",
            id: 9,
            result: { content: [] },
          }),
        )
      ).kind,
    ).toBe("pass");
  });

  // TEST_SCENARIO: a batch can name more tools than a person can read in one error. The refusal names five and counts the rest, so the agent still learns that every call was refused and why.
  it("names at most five tools and counts the rest", async () => {
    const response = refused(
      await limited().send(
        bodyOf([
          ...Array.from({ length: 7 }, (_, i) =>
            toolCall(`slack_tool_${i}`, i + 1),
          ),
        ]),
      ),
    );
    const message = JSON.parse(response.body)[0].error.message;
    expect(message).toContain("and 2 more");
    expect(message).not.toContain("slack_tool_5");
  });

  // TEST_SCENARIO: the agent holds a limited Connection A whose rule for a picked-channel read is ask, and an unlimited B. The request names B, so B's credential is the one the gateway adds, and the hold is filed and keyed for B even though A's rule is the stricter one.
  it("files a hold for the Connection the request names", async () => {
    const { send } = gateFor([
      grantOf("conn-a", [GENERAL], {
        read: "ask",
        write: "block",
        overrides: {},
      }),
      grantOf("conn-b", null, ALLOW_ALL),
    ]);
    const outcome = await send(
      bodyOf(toolCall("slack_read_channel", 1, { channel_id: GENERAL })),
      { connectionId: "conn-b" },
    );
    if (outcome.kind !== "hold") throw new Error(`not held: ${outcome.kind}`);
    expect(outcome.toolCall.connection.connectionId).toBe("conn-b");
  });

  // TEST_SCENARIO: the agent holds a second Slack Connection on the same host, which has no channel limit and allows every tool. The limit of the first grant still holds, also for a request that names the second Connection: a second credential on the host must not lift the first one's limit.
  it("does not let a second unlimited grant on the host lift the limit", async () => {
    const { send } = gateFor([
      grantOf("conn-slack", [GENERAL]),
      grantOf("conn-open", null, ALLOW_ALL),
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

  // TEST_SCENARIO: a grant with no channel limit is what it was before the limit existed: the grant's own rule decides, so a read tool passes and a search is allowed, and nothing checks which channel a call names or which method it uses.
  it("leaves a grant with no channel limit alone", async () => {
    const { send } = gateFor([grantOf("conn-slack", null)]);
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

describe("an ancestor's channel limit at the gate", () => {
  const parentLimited = async (
    own: readonly GrantedConnection[],
    parents: Record<string, string | null>,
    ancestorGrants: Record<string, GrantedConnection[]>,
  ) =>
    gateFor([
      ...own,
      ...(await ancestorLimitedGrants(
        "child",
        async (id) => ancestorGrants[id] ?? [],
        async (id) => parents[id] ?? null,
      )),
    ]);

  // TEST_SCENARIO: a sub-agent was given the same Slack Account without a limit, while its parent holds it with one. The gateway holds the child to the parent's channels, so the child reads a picked channel and is refused a search and any other channel.
  it("holds a child to its parent's limit", async () => {
    const { send } = await parentLimited(
      [grantOf("child-slack", null, ALLOW_ALL)],
      { child: "parent" },
      { parent: [grantOf("parent-slack", [GENERAL])] },
    );
    const named = { connectionId: "child-slack" };
    expect(
      (
        await send(
          bodyOf(toolCall("slack_read_channel", 1, { channel_id: GENERAL })),
          named,
        )
      ).kind,
    ).toBe("pass");
    for (const call of [
      toolCall("slack_read_channel", 2, { channel_id: RANDOM }),
      toolCall("slack_search_public", 3, { channel_id: GENERAL }),
    ]) {
      const response = refused(await send(bodyOf(call), named));
      expect(JSON.parse(response.body).error.message).toContain(
        "parent-slack-name",
      );
    }
  });

  // TEST_SCENARIO: a child launched with no connections of its own was granted the Account later, so it has no connections parent. Its launch parent still holds the Account with a limit, and the walk asks for that parent, so the child is refused a search.
  it("holds a child that took no connections from its parent", async () => {
    const { send } = await parentLimited(
      [grantOf("child-slack", null, ALLOW_ALL)],
      { child: "parent" },
      { parent: [grantOf("parent-slack", [GENERAL])] },
    );
    const response = refused(
      await send(bodyOf(toolCall("slack_search_public", 1)), {
        connectionId: "child-slack",
      }),
    );
    expect(JSON.parse(response.body).error.message).toContain(
      "parent-slack-name",
    );
  });

  // TEST_SCENARIO: Agents can be launched from Agents twenty deep. The walk follows the launch chain to its root, so a limit set twenty Agents above still holds.
  it("finds the root's limit through a deep chain", async () => {
    const depth = 20;
    const parents: Record<string, string | null> = {};
    for (let i = 1; i <= depth; i++)
      parents[`a${i}`] = i === 1 ? "root" : `a${i - 1}`;
    parents.root = null;
    const inherited = await ancestorLimitedGrants(
      `a${depth}`,
      async (id) => (id === "root" ? [grantOf("root-slack", [GENERAL])] : []),
      async (id) => parents[id] ?? null,
    );
    expect(inherited.map((grant) => grant.connection.id)).toEqual([
      "root-slack",
    ]);
    const { send } = gateFor([
      grantOf("child-slack", null, ALLOW_ALL),
      ...inherited,
    ]);
    expect(
      (
        await send(bodyOf(toolCall("slack_search_public", 1)), {
          connectionId: "child-slack",
        })
      ).kind,
    ).toBe("refuse");
    expect(
      (
        await send(
          bodyOf(toolCall("slack_read_channel", 2, { channel_id: GENERAL })),
          { connectionId: "child-slack" },
        )
      ).kind,
    ).toBe("pass");
  });

  // TEST_SCENARIO: the chain goes on above the parent. A grandchild given an unlimited grant is still held to the limit its grandparent set, because the walk reads every ancestor and not only the one above.
  it("holds a grandchild to a grandparent's limit", async () => {
    const { send } = await parentLimited(
      [grantOf("grandchild-slack", null, ALLOW_ALL)],
      { child: "parent", parent: "grandparent" },
      {
        parent: [grantOf("parent-slack", null, ALLOW_ALL)],
        grandparent: [grantOf("grandparent-slack", [GENERAL])],
      },
    );
    expect(
      (
        await send(
          bodyOf(toolCall("slack_read_channel", 1, { channel_id: RANDOM })),
          { connectionId: "grandchild-slack" },
        )
      ).kind,
    ).toBe("refuse");
    expect(
      (
        await send(
          bodyOf(toolCall("slack_read_channel", 2, { channel_id: GENERAL })),
          { connectionId: "grandchild-slack" },
        )
      ).kind,
    ).toBe("pass");
  });

  // TEST_SCENARIO: the ancestor limits a Connection of another host. A grant on another host limits nothing here, so every call of the child's own connection goes on to the gate's other checks.
  it("does nothing for an ancestor's limit on another host", async () => {
    const { send } = await parentLimited(
      [grantOf("child-slack", null, ALLOW_ALL)],
      { child: "parent" },
      {
        parent: [
          grantOf("parent-slack", [GENERAL], null, OTHER_HOST, "custom-mcp"),
        ],
      },
    );
    expect(
      (
        await send(
          bodyOf(toolCall("slack_read_channel", 1, { channel_id: RANDOM })),
          { connectionId: "child-slack" },
        )
      ).kind,
    ).toBe("pass");
    expect((await send(bodyOf(toolCall("slack_search_public", 2)))).kind).toBe(
      "pass",
    );
  });

  // TEST_SCENARIO: the stored Connection names another host than its Slack Template does, such as a row rewritten by hand. The Template is what says where a channel limit applies, so the limit holds on both hosts and a search on the Template's host is refused.
  it("limits the Template's host as well as the stored one", async () => {
    const { send } = gateFor([
      grantOf("conn-slack", [GENERAL], null, OTHER_HOST),
    ]);
    const response = refused(
      await send(bodyOf(toolCall("slack_search_public", 1))),
    );
    expect(JSON.parse(response.body).error.message).toContain(
      "conn-slack-name",
    );
  });

  // TEST_SCENARIO: a request whose real host the gateway did not say is checked against every grant that limits the Agent. An ancestor's limit on a host where the Agent holds no grant of its own is not one of them, since its gateway mounts only its own.
  it("counts an ancestor's limit only on the Agent's own host", async () => {
    const inherited = await ancestorLimitedGrants(
      "child",
      async (id) =>
        id === "parent" ? [grantOf("parent-slack", [GENERAL])] : [],
      async (id) => (id === "child" ? "parent" : null),
    );
    expect(inherited[0]?.inherited).toBe(true);
    expect(
      heldToolAccess([...inherited], templateOf)?.connectionId,
    ).toBeUndefined();
    expect(
      heldToolAccess(
        [grantOf("child-slack", null, ALLOW_ALL), ...inherited],
        templateOf,
      )?.connectionId,
    ).toBe("parent-slack");
  });
});

describe("the release of a call that waited", () => {
  // TEST_SCENARIO: a call of a picked channel asked for approval, and the owner took that channel out of the limit while it waited. The approval must not send it afterwards: the gate checks the whole request again and refuses at the release.
  it("refuses a released call whose channel left the limit", async () => {
    const granted = [
      grantOf("conn-slack", [GENERAL], {
        read: "ask",
        write: "block",
        overrides: {},
      }),
    ];
    const gate = gateFor(granted);
    const held = gate.input(
      bodyOf(toolCall("slack_read_channel", 1, { channel_id: GENERAL })),
    );
    expect((await gate.send(held.body)).kind).toBe("hold");
    const moved = granted[0]!;
    granted[0] = grantOf("conn-slack", [RANDOM]);
    expect(await gate.stillHeld(held)).toBe(false);
    granted[0] = moved;
    expect(await gate.stillHeld(held, ["conn-slack"], true)).toBe(true);
  });
});

describe("a channel limit on a host with no MCP grant of its own", () => {
  // TEST_SCENARIO: the owner of a header-only Connection pointed it at the Slack host, so the child's gateway adds that header there while the parent limits the Slack Account. The parent's channel limit still holds for every request the child sends to that host, so a search is refused; a picked-channel read goes through and names the child's own Connection.
  it("holds a header-only grant to an ancestor's limit on the same host", async () => {
    const header = {
      ...grantOf("child-header", null),
      connection: {
        id: "child-header",
        ownerId: "user-1",
        templateId: "custom-header",
        name: "child-header-name",
        inputs: {},
        auth: {
          kind: "header",
          valueRef: { storeId: "test", path: "child-header", field: "value" },
          headerName: "X-Api-Key",
          valueFormat: "{value}",
        },
        contributions: [
          {
            kind: "egress-inject",
            host: HOST,
            headerName: "X-Api-Key",
            valueFormat: "{value}",
          },
        ],
      } as unknown as Connection,
    };
    const inherited = await ancestorLimitedGrants(
      "child",
      async (id) =>
        id === "parent" ? [grantOf("parent-slack", [GENERAL])] : [],
      async (id) => (id === "child" ? "parent" : null),
    );
    const { send } = gateFor([header, ...inherited]);
    const response = refused(
      await send(bodyOf(toolCall("slack_search_public", 1))),
    );
    expect(JSON.parse(response.body).error.message).toContain(
      "parent-slack-name",
    );
    expect(
      await send(
        bodyOf(toolCall("slack_read_channel", 2, { channel_id: GENERAL })),
      ),
    ).toEqual({ kind: "pass", connectionIds: ["child-header"] });
  });

  // TEST_SCENARIO: the stored Connection no longer reads as an MCP server, or never did, but its grant carries a channel limit. The Template places the limit on its own MCP host, so the limit still holds rather than vanishing with the Connection's contributions.
  it("places a limited grant by its Template", async () => {
    const broken = grantOf("broken-slack", [GENERAL]);
    const withoutContributions = {
      ...broken,
      connection: {
        ...broken.connection,
        contributions: [],
      } as unknown as Connection,
    };
    const { send } = gateFor([
      withoutContributions,
      grantOf("conn-open", null, ALLOW_ALL),
    ]);
    const response = refused(
      await send(bodyOf(toolCall("slack_search_public", 1)), {
        connectionId: "broken-slack",
      }),
    );
    expect(JSON.parse(response.body).error.message).toContain(
      "broken-slack-name",
    );
    expect(
      (
        await send(
          bodyOf(toolCall("slack_read_channel", 2, { channel_id: RANDOM })),
          { connectionId: "broken-slack" },
        )
      ).kind,
    ).toBe("refuse");
  });

  // TEST_SCENARIO: a stored Connection row the store cannot decode still carries a channel limit, so the repository hands it over as a minimal Connection with no auth and no Contributions. The Template places the limit, so a second Connection on the host cannot lift it.
  it("places a limit whose Connection row could not be decoded", async () => {
    const undecoded = {
      ...grantOf("undecoded-slack", [GENERAL]),
      connection: {
        id: "undecoded-slack",
        ownerId: "user-1",
        templateId: "slack",
        name: "undecoded-slack",
        inputs: {},
        auth: { kind: "none" },
        contributions: [],
      } as unknown as Connection,
    };
    const { send } = gateFor([
      undecoded,
      grantOf("conn-open", null, ALLOW_ALL),
    ]);
    const response = refused(
      await send(bodyOf(toolCall("slack_search_public", 1)), {
        connectionId: "conn-open",
      }),
    );
    expect(JSON.parse(response.body).error.message).toContain(
      "undecoded-slack",
    );
  });

  // TEST_SCENARIO: neither the stored Connection nor its Template names an MCP host, so the limit cannot be placed anywhere. It then limits every request, rather than none, so a request to any host is refused.
  it("limits every host when nothing places the grant", async () => {
    const bareTemplate = {
      toolAccess: {
        readTools: ["slack_read_channel"],
        channelReads: { slack_read_channel: "channel_id" },
      },
      defaultToolMode: "read-only" as const,
      authKind: "oauth" as const,
      contributions: [],
    };
    const bare = {
      ...grantOf("bare-slack", [GENERAL]),
      connection: {
        ...grantOf("bare-slack", [GENERAL]).connection,
        templateId: "slack-bare",
        contributions: [],
      } as unknown as Connection,
    };
    const templatesFor = (id: string) =>
      id === "slack-bare" ? bareTemplate : templateOf(id);
    const { send } = gateFor([bare], HOST, templatesFor);
    expect((await send(bodyOf(toolCall("slack_search_public", 1)))).kind).toBe(
      "refuse",
    );
    expect(
      (
        await send(bodyOf(toolCall("slack_search_public", 2)), {
          host: OTHER_HOST,
          tlsHost: OTHER_HOST,
        })
      ).kind,
    ).toBe("refuse");
  });
});

describe("a channel limit through the egress gate", () => {
  // TEST_SCENARIO: a child holds its own Slack Connection B, and its parent limits Connection A on the same host. A read of a picked channel is allowed end to end, and the gate names only the Connection the child holds, so the release does not ask for a grant of the parent's Connection.
  it("allows a picked-channel read and names the child's own grant", async () => {
    const inherited = await ancestorLimitedGrants(
      "child",
      async (id) =>
        id === "parent" ? [grantOf("parent-slack", [GENERAL])] : [],
      async (id) => (id === "child" ? "parent" : null),
    );
    const own = [grantOf("child-slack", null, ALLOW_ALL)];
    const granted = [...own, ...inherited];
    const repo = makeFakeApprovalsRepo();
    const bus = makeFakeApprovalsBus();
    const gate = createExtAuthzGate({
      repo: repo.repo,
      bus: bus.bus,
      cardReach: { reachOf: async () => "unlinked" as const },
      attendance: {
        channelTurnKinds: async () => [],
        hasAddressedTurn: async () => false,
        hasReleasedTurn: async () => false,
        hasOpenChannelTurn: async () => false,
        hasInteractiveSession: async () => false,
      },
      identityResolver: {
        resolve: async (agentId) => ({ ownerSub: "user-1", agentId }),
      },
      ruleMatcher: {
        match: async () => ({
          verdict: "allow" as const,
          rule: { host: "*", method: "*", pathPattern: "*" },
        }),
      },
      providerScopes: { covers: async () => false },
      holdSeconds: 30,
      spend: { checkCall: async () => ({ verdict: "allow" as const }) },
      questions: { ask: async () => {} },
      platformAllowedAuthorities: [],
      waitingRuleSpeaksFor: () => false,
      toolAccess: createToolAccessGate({
        connections: {
          forAgent: async () => ({
            limiting: (request) => toolAccessFor(granted, templateOf, request),
            held: () => heldToolAccess(granted, templateOf),
            granted: (connectionId) =>
              own.some((grant) => grant.connection.id === connectionId),
          }),
        },
      }),
      toolCallLabels: noToolCallLabels,
    });
    const send = (body: ModelCallBody) =>
      gate.gateRequest({
        agentId: "child",
        host: HOST,
        port: 443,
        tls: true,
        method: "POST",
        path: "/mcp",
        body,
        connectionId: "child-slack",
        tlsHost: HOST,
      });
    expect(
      await send(
        bodyOf(toolCall("slack_read_channel", 1, { channel_id: GENERAL })),
      ),
    ).toBe("allow");
  });
});

describe("a rule that became ask while a request waited", () => {
  // TEST_SCENARIO: a request waited for a network approval, and while it waited the owner changed the tool's rule to ask. The release must not send it as if it were allowed: a check that now holds it passes only when the request's own tool call was approved.
  it("refuses an unapproved hold at the release", async () => {
    const granted = [
      grantOf("conn-slack", [GENERAL], {
        read: "allow",
        write: "block",
        overrides: {},
      }),
    ];
    const gate = gateFor(granted);
    const held = gate.input(
      bodyOf(toolCall("slack_read_channel", 1, { channel_id: GENERAL })),
    );
    expect(await gate.stillHeld(held, ["conn-slack"], true)).toBe(true);
    granted[0] = grantOf("conn-slack", [GENERAL], {
      read: "ask",
      write: "block",
      overrides: {},
    });
    expect(await gate.stillHeld(held, ["conn-slack"])).toBe(false);
    expect(await gate.stillHeld(held, ["conn-slack"], true)).toBe(true);
  });
});
