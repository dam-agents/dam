// TEST_OVERVIEW: the MCP entries a Session carries in its session/new, session/load and session/resume. Every entry the mcp-entry driver wrote goes, the platform's own first, each with the Session's reference as a header after its own, so a Connection's tool call names its Session as the platform's calls do. An entry's own header of that name is replaced, never doubled. Nothing written yet carries nothing.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFileDocumentStoreBackend } from "../../core/document-store.js";
import { createPlatformMcpEntryStore } from "../../modules/acp/infrastructure/platform-mcp-entry-store.js";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0))
    rmSync(home, { recursive: true, force: true });
});
const backend = () => {
  const home = mkdtempSync(join(tmpdir(), "session-mcp-"));
  homes.push(home);
  return createFileDocumentStoreBackend(home);
};

describe("the MCP entries of a Session", () => {
  // TEST_SCENARIO: a Connection's entry and the platform's are written; a Session's servers carry both, the platform's first, each with its ref.
  it("carries every entry with the Session's reference", () => {
    const store = createPlatformMcpEntryStore(backend());
    expect(store.sessionServers("ref-a")).toEqual([]);
    store.set([
      {
        name: "github",
        url: "https://api.githubcopilot.com/mcp",
        headers: { "x-platform-session-ref": "forged" },
      },
      {
        name: "platform-outbound",
        url: "http://hs/mcp",
        headers: { "X-A": "1" },
      },
    ]);
    expect(store.sessionServers("ref-a")).toEqual([
      {
        type: "http",
        name: "platform-outbound",
        url: "http://hs/mcp",
        headers: [
          { name: "X-A", value: "1" },
          { name: "x-platform-session-ref", value: "ref-a" },
        ],
      },
      {
        type: "http",
        name: "github",
        url: "https://api.githubcopilot.com/mcp",
        headers: [{ name: "x-platform-session-ref", value: "ref-a" }],
      },
    ]);
    expect(store.sessionServers("ref-b")[1]).toMatchObject({
      headers: [{ name: "x-platform-session-ref", value: "ref-b" }],
    });
  });
});
