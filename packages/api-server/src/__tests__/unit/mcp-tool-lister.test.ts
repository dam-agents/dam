// TEST_OVERVIEW: the MCP tool lister reads an MCP server's tools and returns a stored failure reason when the server refuses or sends unreadable output. Provider response text and JSON-RPC error messages from the MCP server must never reach the stored reason.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMcpToolLister } from "../../modules/connections/infrastructure/mcp-tool-lister.js";

describe("createMcpToolLister", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // TEST_SCENARIO: an MCP server answers with an unreadable response or a JSON-RPC error carrying provider text; the returned failure reason reports only fixed text or error codes and omits the provider text.
  it("keeps provider response text out of the failure reason", async () => {
    const marker = "MCP_LISTER_SECRET_MARKER_618";

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 0,
              error: { code: -32000, message: `secret ${marker}` },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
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

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(`${marker} not valid json`, {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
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
