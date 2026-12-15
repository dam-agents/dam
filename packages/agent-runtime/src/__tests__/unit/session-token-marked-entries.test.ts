// TEST_OVERVIEW: the Session token goes only on an MCP entry the api-server marked to carry it, which is a Connection's entry whose requests the gateway reads and strips. An entry without the mark, as that of a Connection with no credential, carries no token in a Session's session/new, session/load and session/resume, and none in the file of a harness whose entries name variables, as Pi's: its requests pass the gateway unread, so a token would reach the server the Connection names. Its calls act for nobody. The driver hands each entry's mark on to the Sessions.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DispatchContext } from "agent-runtime-api";
import { createFileDocumentStoreBackend } from "../../core/document-store.js";
import { createPlatformMcpEntryStore } from "../../modules/acp/infrastructure/platform-mcp-entry-store.js";
import { createMcpEntryPlugin } from "../../modules/runtime-channel/drivers/mcp-entry-plugin.js";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0))
    rmSync(home, { recursive: true, force: true });
});
const newHome = () => {
  const home = mkdtempSync(join(tmpdir(), "session-token-marked-"));
  homes.push(home);
  return home;
};

describe("the Session token on marked MCP entries only", () => {
  // TEST_SCENARIO: a Session with a token carries two Connections' entries: one marked, one of a Connection with no credential and so no mark. Only the marked one gets the token; the other gets no session header at all, and an own header of that name is still dropped.
  it("gives a Session's token to a marked entry and none to an unmarked one", () => {
    const store = createPlatformMcpEntryStore(
      createFileDocumentStoreBackend(newHome()),
    );
    store.set([
      {
        name: "github",
        url: "https://api.githubcopilot.com/mcp",
        carriesSessionToken: true,
      },
      {
        name: "custom",
        url: "https://mcp.example.com/mcp",
        headers: { "X-A": "1", "x-platform-session-token": "forged" },
      },
    ]);
    expect(store.sessionServers("ref-a", "tok-a")).toEqual([
      {
        type: "http",
        name: "github",
        url: "https://api.githubcopilot.com/mcp",
        headers: [{ name: "x-platform-session-token", value: "tok-a" }],
      },
      {
        type: "http",
        name: "custom",
        url: "https://mcp.example.com/mcp",
        headers: [{ name: "X-A", value: "1" }],
      },
    ]);
  });

  // TEST_SCENARIO: Pi reads the token as a variable in its own file. The driver writes that header on the marked entry only, and tells the Sessions which entry is marked.
  it("writes the token variable on a marked entry of the file only", async () => {
    const home = newHome();
    const ctx: DispatchContext = {
      agentHome: home,
      pluginStateDir: join(home, ".platform-state"),
      log: () => {},
    };
    const heard: unknown[] = [];
    await createMcpEntryPlugin({ onEntries: (e) => heard.push(e) }).bind!(
      "mcp-entry",
      {
        impl: "mcp-entry",
        path: "$HOME/.pi/mcp.json",
        keyPath: "mcpServers",
        sessionRef: "${PLATFORM_SESSION_REF}",
        sessionToken: "${PLATFORM_SESSION_TOKEN}",
      },
    )(
      [
        {
          kind: "mcp-entry",
          name: "github",
          url: "https://api.githubcopilot.com/mcp",
          carriesSessionToken: true,
        },
        {
          kind: "mcp-entry",
          name: "custom",
          url: "https://mcp.example.com/mcp",
        },
      ],
      ctx,
    );
    const file = JSON.parse(
      readFileSync(join(home, ".pi/mcp.json"), "utf8"),
    ) as { mcpServers: Record<string, unknown> };
    expect(file.mcpServers).toEqual({
      github: {
        type: "http",
        url: "https://api.githubcopilot.com/mcp",
        headers: { "x-platform-session-token": "${PLATFORM_SESSION_TOKEN}" },
      },
      custom: { type: "http", url: "https://mcp.example.com/mcp" },
    });
    expect(heard).toEqual([
      [
        {
          name: "github",
          url: "https://api.githubcopilot.com/mcp",
          carriesSessionToken: true,
        },
        { name: "custom", url: "https://mcp.example.com/mcp" },
      ],
    ]);
  });
});
