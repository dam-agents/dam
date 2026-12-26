// TEST_OVERVIEW: the MCP tool lister reads an MCP server's tools and returns a stored failure reason when the server refuses or sends unreadable output. Provider response text and JSON-RPC error messages from the MCP server must never reach the stored reason.
import { afterEach, describe, expect, it } from "vitest";
import { createMcpToolLister } from "../../modules/connections/infrastructure/mcp-tool-lister.js";
import { configureOutboundTransport } from "../../modules/connections/infrastructure/outbound-fetch.js";
import { configureOutboundTargets } from "../../modules/connections/infrastructure/refused-target.js";

describe("createMcpToolLister", () => {
  afterEach(() => {
    configureOutboundTransport();
    configureOutboundTargets({ allowPrivateTargets: false });
  });

  // TEST_SCENARIO: a server lists one tool that takes one argument. The lister returns the tool with that argument, which the owner then picks from.
  it("returns the arguments of a tool", async () => {
    configureOutboundTargets({
      allowPrivateTargets: false,
      resolveHost: async () => [{ address: "203.0.113.10", family: 4 }],
    });
    const result = {
      protocolVersion: "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "s", version: "1" },
      tools: [
        { name: "w", inputSchema: { type: "object", properties: { a: {} } } },
      ],
    };
    configureOutboundTransport(async (_url, init) => {
      const { id } = JSON.parse(String(init?.body ?? "{}"));
      if (id === undefined) return new Response(null, { status: 202 });
      return Response.json({ jsonrpc: "2.0", id, result });
    });
    const url = new URL("https://mcp.example.com/mcp");
    expect(await createMcpToolLister().list(url, {})).toMatchObject({
      tools: [{ name: "w", arguments: [{ name: "a", required: false }] }],
    });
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
