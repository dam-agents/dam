// TEST_OVERVIEW: the MCP entries a Session carries in its session/new, session/load and session/resume. Every entry the mcp-entry driver wrote goes, the platform's own first. The platform's entry carries the Session's reference as a header after its own, for the platform server; every Connection's entry marked for it carries the Session's token instead, which the gateway's check verifies, and never the plain reference. An entry's own header of either name is dropped, never doubled or kept. A Session with no token gives a Connection's entry no session header. Nothing written yet carries nothing.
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

const written = () => {
  const store = createPlatformMcpEntryStore(backend());
  store.set([
    {
      name: "github",
      url: "https://api.githubcopilot.com/mcp",
      headers: {
        "x-platform-session-ref": "forged",
        "X-Platform-Session-Token": "forged",
      },
      carriesSessionToken: true,
    },
    {
      name: "platform-outbound",
      url: "http://hs/mcp",
      headers: { "X-A": "1", "x-platform-session-token": "forged" },
    },
  ]);
  return store;
};

describe("the MCP entries of a Session", () => {
  // TEST_SCENARIO: a Connection's entry and the platform's are written; a Session's servers carry both, the platform's first with the Session's ref, the Connection's with its token alone.
  it("carries the ref on the platform's entry and the token on a Connection's", () => {
    expect(
      createPlatformMcpEntryStore(backend()).sessionServers("ref-a", "tok-a"),
    ).toEqual([]);
    const store = written();
    expect(store.sessionServers("ref-a", "tok-a")).toEqual([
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
        headers: [{ name: "x-platform-session-token", value: "tok-a" }],
      },
    ]);
    expect(store.sessionServers("ref-b", "tok-b")[1]).toMatchObject({
      headers: [{ name: "x-platform-session-token", value: "tok-b" }],
    });
  });

  // TEST_SCENARIO: the api-server gave the Session no token; the platform's entry still carries the ref, and a Connection's entry carries no session header, so its calls act for nobody rather than name the Session by its plain reference.
  it("gives a Connection's entry no session header without a token", () => {
    const servers = written().sessionServers("ref-a", null);
    expect(servers[0]).toMatchObject({
      headers: [
        { name: "X-A", value: "1" },
        { name: "x-platform-session-ref", value: "ref-a" },
      ],
    });
    expect(servers[1]).toMatchObject({ headers: [] });
  });
});
