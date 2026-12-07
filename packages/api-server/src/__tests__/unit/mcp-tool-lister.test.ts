// TEST_OVERVIEW: the tool list the api-server reads from an MCP server, as an MCP client against a real server over HTTP, and as a Connection stores it. Each tool keeps the server's description, trimmed and cut to 2,000 characters, and a tool the server gives no description, or only whitespace, has none. A stored list read before descriptions were kept still reads, its tools without one. The lister returns a stored failure reason when the server refuses or sends unreadable output; provider response text and JSON-RPC error messages from the MCP server never reach the stored reason.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_TOOL_DESCRIPTION_LENGTH } from "api-server-api";
import { createMcpToolLister } from "../../modules/connections/infrastructure/mcp-tool-lister.js";
import { toConnection } from "../../modules/connections/infrastructure/connections-repository.js";
import { configureOutboundTransport } from "../../modules/connections/infrastructure/outbound-fetch.js";
import { configureOutboundTargets } from "../../modules/connections/infrastructure/refused-target.js";

describe("createMcpToolLister", () => {
  afterEach(() => {
    configureOutboundTransport();
    configureOutboundTargets({ allowPrivateTargets: false });
  });

  // TEST_SCENARIO: an MCP server answers with an unreadable response or a JSON-RPC error carrying provider text; the returned failure reason reports only fixed text or error codes and omits the provider text.
  it("keeps provider response text out of the failure reason", async () => {
    const marker = "MCP_LISTER_SECRET_MARKER_618";
    configureOutboundTargets({
      allowPrivateTargets: false,
      resolveHost: async () => [{ address: "203.0.113.10", family: 4 }],
    });

    configureOutboundTransport(
      async () =>
        new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 0,
            error: { code: -32000, message: `secret ${marker}` },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    const rpcOutcome = await createMcpToolLister().list(
      new URL("https://mcp.example.com/mcp"),
      { Authorization: "Bearer tok" },
    );
    expect(rpcOutcome.ok).toBe(false);
    if (!rpcOutcome.ok) {
      expect(rpcOutcome.reason).toContain("-32000");
      expect(rpcOutcome.reason).not.toContain(marker);
    }

    configureOutboundTransport(
      async () =>
        new Response(`${marker} not valid json`, {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const badJsonOutcome = await createMcpToolLister().list(
      new URL("https://mcp.example.com/mcp"),
      { Authorization: "Bearer tok" },
    );
    expect(badJsonOutcome.ok).toBe(false);
    if (!badJsonOutcome.ok) {
      expect(badJsonOutcome.reason).not.toContain(marker);
    }
  });
});

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
  configureOutboundTransport();
  configureOutboundTargets({ allowPrivateTargets: false });
});

const LONG = `${"x".repeat(MAX_TOOL_DESCRIPTION_LENGTH)}tail`;

// UNIT_BOUNDARY_DESCRIPTION: an MCP server whose tools carry a description with surrounding whitespace, one longer than a Connection keeps, one of only whitespace, and none.
async function mcpServer(): Promise<URL> {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d: Buffer) => (body += d));
    req.on("end", () => {
      void (async () => {
        const mcp = new McpServer({ name: "notes", version: "1" });
        const empty = { content: [] };
        mcp.registerTool(
          "notes_search",
          {
            description: "  Searches the notes by their words.\n",
            annotations: { readOnlyHint: true },
          },
          () => empty,
        );
        mcp.registerTool("notes_write", { description: LONG }, () => empty);
        mcp.registerTool("notes_blank", { description: "   " }, () => empty);
        mcp.registerTool("notes_bare", {}, () => empty);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
        await mcp.connect(transport);
        await transport.handleRequest(
          req,
          res,
          body ? (JSON.parse(body) as unknown) : undefined,
        );
      })();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(
    () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  );
  return new URL(
    `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
  );
}

const row = {
  id: "conn-1",
  owner: "owner-sub",
  templateId: "custom-mcp-none",
  name: "notes",
  inputs: { url: "https://mcp.example.com/mcp" },
  auth: { kind: "none" },
  contributions: [],
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
};

describe("the tool list of an MCP server", () => {
  // TEST_SCENARIO: the server describes its tools. A listed tool keeps its description, trimmed; one longer than 2,000 characters is cut to 2,000; a tool with only whitespace or no description has none.
  it("keeps each tool's description, trimmed and capped", async () => {
    const local = await mcpServer();
    configureOutboundTargets({
      allowPrivateTargets: false,
      resolveHost: async () => [{ address: "203.0.113.10", family: 4 }],
    });
    configureOutboundTransport(async (target, { dispatcher: _, ...init }) =>
      fetch(new URL(`${target.pathname}${target.search}`, local), init),
    );
    const outcome = await createMcpToolLister().list(
      new URL(`http://mcp.example.com:${local.port}/mcp`),
      {},
    );
    expect(outcome).toEqual({
      ok: true,
      tools: [
        {
          name: "notes_search",
          readOnly: true,
          description: "Searches the notes by their words.",
        },
        {
          name: "notes_write",
          readOnly: false,
          description: "x".repeat(MAX_TOOL_DESCRIPTION_LENGTH),
        },
        { name: "notes_blank", readOnly: false },
        { name: "notes_bare", readOnly: false },
      ],
    });
  });

  // TEST_SCENARIO: a Connection stored its list before descriptions were kept, and another stored one with them. Both read, the older one's tools without a description.
  it("reads a stored list with and without descriptions", () => {
    const listedAt = "2026-12-01T00:00:00.000Z";
    const older = toConnection({
      ...row,
      toolAccess: {
        tools: [{ name: "notes_search", readOnly: true }],
        listedAt,
        listError: null,
      },
    });
    expect(older?.toolAccess?.tools).toEqual([
      { name: "notes_search", readOnly: true },
    ]);
    const newer = toConnection({
      ...row,
      toolAccess: {
        tools: [
          {
            name: "notes_search",
            readOnly: true,
            description: "Searches the notes.",
          },
        ],
        listedAt,
        listError: null,
      },
    });
    expect(newer?.toolAccess?.tools).toEqual([
      {
        name: "notes_search",
        readOnly: true,
        description: "Searches the notes.",
      },
    ]);
  });
});
