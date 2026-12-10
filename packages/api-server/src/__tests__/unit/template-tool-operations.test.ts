// TEST_OVERVIEW: a Connection Template can carry the operations of its MCP server's tools as data, in the `ToolOperationsDefinition` format, and the registry refuses one the format rejects when it loads the Template. A Connection's operations are the shipped ones with its Template's own over them: a tool the Template defines replaces the shipped one for that Template's Connections only, and every other tool keeps what ships, so a Connection whose Template defines none, a custom MCP server's included, gets exactly the shipped operations. The gate decides a call by the operations of the Connection that decides it, the owner's tool access takes rules of those operations and no others, the Connection's view carries them for the tool access screen and the CLI, and the Sentry API's read answers them.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  shippedToolOperationsWith,
  type Connection,
  type GrantToolAccess,
  type ToolOperationsDefinition,
} from "api-server-api";
import { createSentryApi } from "../../apps/sentry-api/app.js";
import {
  createToolAccessGate,
  type ToolAccessQuery,
} from "../../modules/approvals/services/tool-access-gate.js";
import { sentryToolRulesOf } from "../../modules/connections/compose.js";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import {
  createConnectionTemplateRegistry,
  type ConnectionTemplate,
} from "../../modules/connections/domain/connection-template.js";
import {
  heldToolAccess,
  toolAccessFor,
  toolOperationsOf,
} from "../../modules/connections/domain/tool-access.js";
import {
  fakeMcpToolLister,
  serviceHarness,
} from "../helpers/connections-service.js";
import {
  opaDecisionsOf,
  startOpa,
  toolAccessDataOfGrants,
  type AnsweredGrant,
  type RunningOpa,
} from "../helpers/opa.js";

const SHIPPED = shippedToolOperationsWith();
const ISSUE_WRITE = ["close", "reopen", "assign", "label", "edit", "create"];

const TICKET_WRITE: ToolOperationsDefinition = {
  ticket_write: {
    operations: [
      {
        name: "resolve",
        when: { equals: { argument: "action", words: ["resolve"] } },
      },
      { name: "comment", when: { present: "comment" } },
    ],
  },
};

const ISSUE_WRITE_OF_FORGE: ToolOperationsDefinition = {
  issue_write: {
    operations: [
      {
        name: "create",
        when: { equals: { argument: "method", words: ["create"] } },
      },
      {
        name: "change",
        when: { equals: { argument: "method", words: ["update"] } },
      },
    ],
  },
};

const CATALOG = buildCatalog({});
const CUSTOM_MCP = CATALOG.find(({ id }) => id === "custom-mcp-none")!;

const TICKETS: ConnectionTemplate = {
  ...CUSTOM_MCP,
  id: "tickets",
  name: "Tickets",
  isCustom: false,
  toolOperations: TICKET_WRITE,
};

const FORGE: ConnectionTemplate = {
  ...CUSTOM_MCP,
  id: "forge",
  name: "Forge",
  isCustom: false,
  toolOperations: ISSUE_WRITE_OF_FORGE,
};

const templates = createConnectionTemplateRegistry([
  ...CATALOG,
  TICKETS,
  FORGE,
]);

describe("a Template's own tool operations at load", () => {
  // TEST_SCENARIO: an operator writes a Template whose operations the format rejects: an operation named "unknown", a word not in lower case, a condition the format does not have. Loading the Template fails and the error names the Template, so a bad definition never reaches a decision. A Template that makes no MCP Connection has no tool calls to read, so operations on it are refused too. The shipped catalog and Templates with valid operations load.
  it("refuses a malformed definition", () => {
    const malformed: unknown[] = [
      { t: { operations: [{ name: "unknown", when: { present: "a" } }] } },
      {
        t: {
          operations: [
            { name: "x", when: { equals: { argument: "a", words: ["X"] } } },
          ],
        },
      },
      { t: { operations: [{ name: "x", when: { matches: "a" } }] } },
      { t: { operations: [] } },
    ];
    for (const toolOperations of malformed)
      expect(() =>
        createConnectionTemplateRegistry([
          {
            ...TICKETS,
            id: "broken",
            toolOperations: toolOperations as ToolOperationsDefinition,
          },
        ]),
      ).toThrow(
        /connection template "broken" declares tool operations the format rejects/,
      );
    const header = CATALOG.find(({ id }) => id === "custom-header")!;
    expect(() =>
      createConnectionTemplateRegistry([
        { ...header, toolOperations: TICKET_WRITE },
      ]),
    ).toThrow(
      /connection template "custom-header" declares tool operations, but it makes no MCP Connection/,
    );
    expect(templates.get("tickets")).toBe(TICKETS);
    expect(CATALOG.some((t) => t.toolOperations !== undefined)).toBe(false);
  });
});

describe("a Connection's operations", () => {
  // TEST_SCENARIO: a Template that defines a tool of its own gets its operations beside the shipped ones; one that defines issue_write replaces the shipped issue_write for its Connections, so a close is its "change"; a Template with none, a custom MCP server's, and no Template at all get exactly the shipped operations.
  it("are the Template's own over the shipped ones", () => {
    const tickets = toolOperationsOf(TICKETS);
    expect(tickets.operationsOfTool("ticket_write")).toEqual([
      "resolve",
      "comment",
    ]);
    expect(tickets.operationsOfTool("issue_write")).toEqual(ISSUE_WRITE);
    expect(
      tickets.operationsOfCall("ticket_write", {
        action: "resolve",
        comment: "c",
      }),
    ).toEqual(["resolve", "comment"]);
    expect(tickets.names).toEqual({
      issue_write: ISSUE_WRITE,
      ticket_write: ["resolve", "comment"],
    });

    const forge = toolOperationsOf(FORGE);
    expect(forge.operationsOfTool("issue_write")).toEqual(["create", "change"]);
    expect(
      forge.operationsOfCall("issue_write", {
        method: "update",
        state: "closed",
      }),
    ).toEqual(["change"]);
    expect(
      toolOperationsOf(CUSTOM_MCP).operationsOfCall("issue_write", {
        method: "update",
        state: "closed",
      }),
    ).toEqual(["close"]);

    for (const template of [CUSTOM_MCP, null, undefined])
      expect(toolOperationsOf(template)).toBe(SHIPPED);
    expect(toolOperationsOf(TICKETS)).toBe(tickets);
  });
});

const connectionOf = (
  id: string,
  templateId: string,
  host: string,
): Connection =>
  ({
    id,
    ownerId: "user-1",
    templateId,
    name: id,
    inputs: {},
    auth: {
      kind: "header",
      valueRef: { storeId: "test", path: id, field: "value" },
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
  }) as unknown as Connection;

const ALLOWS: GrantToolAccess = {
  read: "allow",
  write: "allow",
  overrides: {},
};

describe("the gate decides by the Connection's operations", () => {
  let opa: RunningOpa;
  beforeAll(async () => {
    opa = await startOpa();
  });
  afterAll(async () => {
    await opa.stop();
  });

  function gateOf(held: readonly AnsweredGrant[]) {
    const templateOf = (id: string) => templates.get(id);
    const asked: ToolAccessQuery[] = [];
    const decisions = opaDecisionsOf(opa, () =>
      toolAccessDataOfGrants({ "agent-1": held }, templateOf),
    );
    const gate = createToolAccessGate({
      connections: {
        forAgent: async () => ({
          limiting: (request) => toolAccessFor(held, templateOf, request),
          held: () => heldToolAccess(held, templateOf),
          granted: (id) => held.some((g) => g.connection.id === id),
        }),
      },
      decisions: {
        decide(query) {
          asked.push(query);
          return decisions.decide(query);
        },
      },
      people: { of: async () => [] },
    });
    const call = async (
      connectionId: string,
      host: string,
      name: string,
      args: Record<string, unknown>,
    ) => {
      const outcome = await gate.check({
        agentId: "agent-1",
        identity: { ownerSub: "user-1", agentId: "agent-1" },
        via: undefined,
        host,
        tls: true,
        tlsHost: host,
        method: "POST",
        path: "/mcp",
        connectionId,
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
      return outcome.kind === "refuse"
        ? (JSON.parse(outcome.response.body).error.message as string)
        : outcome.kind;
    };
    return { call, asked };
  }

  // TEST_SCENARIO: the owner blocks the resolve operation of ticket_write, a tool only the Tickets Template defines. A call that resolves is refused naming that operation; a call that only comments passes; the policy is asked with the operations the Template defines.
  it("decides a Template's own tool by its operations", async () => {
    const { call, asked } = gateOf([
      {
        connection: connectionOf("conn-t", "tickets", "tickets.example.com"),
        toolAccess: {
          ...ALLOWS,
          operations: { ticket_write: { resolve: "block" } },
        },
        channels: null,
      },
    ]);
    expect(
      await call("conn-t", "tickets.example.com", "ticket_write", {
        action: "resolve",
      }),
    ).toContain(
      'the resolve operation of the tool "ticket_write" is blocked for this agent on the Connection "conn-t"',
    );
    expect(
      await call("conn-t", "tickets.example.com", "ticket_write", {
        comment: "looking",
      }),
    ).toBe("pass");
    expect(asked.map((q) => q.operations)).toEqual([["resolve"], ["comment"]]);
  });

  // TEST_SCENARIO: one Agent holds a Forge Connection, whose Template replaces issue_write, and a custom MCP Connection on another host, which keeps the shipped issue_write. The same close call is Forge's "change", blocked there, and the shipped "close", allowed on the other Connection, whose close rule is its own.
  it("reads an overridden tool by that Connection's Template only", async () => {
    const { call, asked } = gateOf([
      {
        connection: connectionOf("conn-f", "forge", "forge.example.com"),
        toolAccess: {
          ...ALLOWS,
          operations: { issue_write: { change: "block" } },
        },
        channels: null,
      },
      {
        connection: connectionOf(
          "conn-g",
          "custom-mcp-none",
          "github.example.com",
        ),
        toolAccess: {
          ...ALLOWS,
          write: "block",
          overrides: { issue_write: "block" },
          operations: { issue_write: { close: "allow" } },
        },
        channels: null,
      },
    ]);
    const close = { method: "update", issue_number: 7, state: "closed" };
    expect(
      await call("conn-f", "forge.example.com", "issue_write", close),
    ).toContain('the change operation of the tool "issue_write" is blocked');
    expect(
      await call("conn-g", "github.example.com", "issue_write", close),
    ).toBe("pass");
    expect(asked.map((q) => q.operations)).toEqual([["change"], ["close"]]);
  });
});

const LISTED = [
  { name: "ticket_read", readOnly: true },
  { name: "ticket_write", readOnly: false },
  { name: "issue_write", readOnly: false },
];

async function world(templateId: string) {
  const h = serviceHarness({
    templates,
    brandName: "Platform",
    mcpToolLister: fakeMcpToolLister({ ok: true, tools: LISTED }),
  });
  const id = await h.svc.createFromTemplate({
    templateId,
    authKind: "none",
    name: templateId,
    url: "https://mcp.example.com/mcp",
    headerName: "X-Api-Key",
    value: "key",
  });
  await h.svc.setAgentConnections("agent-1", [id]);
  const set = (operations: GrantToolAccess["operations"]) =>
    h.svc.setGrantToolAccess({
      agentId: "agent-1",
      connectionId: id,
      access: { read: "allow", write: "ask", overrides: {}, operations },
    });
  return { h, id, set };
}

describe("the owner's tool access and the Connection's view", () => {
  // TEST_SCENARIO: on a Tickets Connection the owner sets a rule of resolve, an operation only its Template defines, and it is kept. The same rule on a custom MCP Connection, whose Template defines none, is refused as it is today; on a Forge Connection the shipped close of issue_write is refused, since Forge's issue_write has create and change. The Connection's view, which the tool access screen and the CLI read, carries each Connection's operations, the custom one exactly the shipped ones.
  it("take the Connection's own operations", async () => {
    const tickets = await world("tickets");
    await tickets.set({ ticket_write: { resolve: "block" } });
    expect(
      (await tickets.h.svc.getAgentConnections("agent-1")).connections[0]
        ?.toolAccess?.operations,
    ).toEqual({ ticket_write: { resolve: "block" } });
    expect(
      (await tickets.h.svc.getConnection(tickets.id))?.toolAccess?.operations,
    ).toEqual({
      issue_write: ISSUE_WRITE,
      ticket_write: ["resolve", "comment"],
    });

    const custom = await world("custom-mcp-none");
    await expect(
      custom.set({ ticket_write: { resolve: "block" } }),
    ).rejects.toThrow(
      'The tool "ticket_write" has no operations to set a rule for.',
    );
    await custom.set({ issue_write: { close: "block" } });
    expect(
      (await custom.h.svc.getConnection(custom.id))?.toolAccess?.operations,
    ).toEqual(SHIPPED.names);

    const forge = await world("forge");
    await expect(
      forge.set({ issue_write: { close: "block" } }),
    ).rejects.toThrow(
      'The tool "issue_write" has no operation "close"; its operations are create, change.',
    );
    await forge.set({ issue_write: { change: "block" } });
    expect(
      (await forge.h.svc.getConnection(forge.id))?.toolAccess?.operations,
    ).toEqual({ issue_write: ["create", "change"] });
  });

  // TEST_SCENARIO: Sentry's onboarding reads the Agent's Connections through the in-cluster API. A Tickets Connection answers ticket_write's operations from its Template beside the shipped issue_write, and Sentry's write of a rule of resolve is taken.
  it("answers the Sentry API's read", async () => {
    const { h, id } = await world("tickets");
    const app = createSentryApi({
      token: "sentry-service-token-of-the-install",
      agents: { list: () => Promise.reject(new Error("not in this test")) },
      toolRules: sentryToolRulesOf({
        agentOf: async (agentId) =>
          agentId === "agent-1" ? { owner: "owner", sentry: true } : null,
        connectionOwnerOf: async (connectionId) =>
          h.rows.get(connectionId)?.ownerId ?? null,
        serviceFor: () => h.svc,
      }),
      companyPolicy: {
        read: () => Promise.reject(new Error("not in this test")),
        write: () => Promise.reject(new Error("not in this test")),
      },
      agentPolicy: {
        read: () => Promise.reject(new Error("not in this test")),
        write: () => Promise.reject(new Error("not in this test")),
      },
    });
    const headers = {
      authorization: "Bearer sentry-service-token-of-the-install",
      "content-type": "application/json",
    };
    const read = await (
      await app.request("/internal/sentry/agents/agent-1/tool-rules", {
        headers,
      })
    ).json();
    expect(read.connections).toEqual([
      expect.objectContaining({
        connection: id,
        operations: {
          ticket_write: ["resolve", "comment"],
          issue_write: ISSUE_WRITE,
        },
      }),
    ]);
    const written = await app.request(
      `/internal/sentry/agents/agent-1/connections/${id}/tool-rules`,
      {
        method: "PUT",
        headers,
        body: JSON.stringify({
          rules: [
            {
              tool: "ticket_write",
              operation: "resolve",
              mode: "block",
              reason: "Never resolves tickets.",
            },
          ],
        }),
      },
    );
    expect(written.status).toBe(200);
  });
});
