import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Contribution, DispatchContext } from "agent-runtime-api";
import { createMcpEntryPlugin } from "../../modules/runtime-channel/drivers/mcp-entry-plugin.js";

let home: string;
let ctx: DispatchContext;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "mcp-entry-"));
  ctx = {
    agentHome: home,
    pluginStateDir: join(home, ".state"),
    log: () => {},
  };
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const entry = (name: string, url: string): Contribution => ({
  kind: "mcp-entry",
  name,
  url,
});

const readConfig = (path: string) =>
  JSON.parse(readFileSync(join(home, path), "utf8")) as Record<
    string,
    Record<string, unknown>
  >;

const bind = (binding: Record<string, unknown>) =>
  createMcpEntryPlugin().bind!("mcp-entry", {
    impl: "mcp-entry",
    path: "$HOME/.bob/settings/mcp.json",
    keyPath: "mcpServers",
    ...binding,
  });

describe("mcp-entry plugin", () => {
  it("merges `extraFields` into every entry (Bob 2.0's transportType)", async () => {
    await bind({ extraFields: { transportType: "http" } })(
      [entry("outbound", "http://hs/mcp")],
      ctx,
    );
    expect(readConfig(".bob/settings/mcp.json").mcpServers).toEqual({
      outbound: {
        type: "http",
        url: "http://hs/mcp",
        transportType: "http",
      },
    });
  });

  it("rejects an `extraFields` key the driver builds itself", () => {
    expect(() => bind({ extraFields: { url: "" } })).toThrow(/cannot be set/);
    expect(() =>
      bind({ urlKey: "httpUrl", extraFields: { httpUrl: "x" } }),
    ).toThrow(/cannot be set/);
    expect(() =>
      bind({ headersKey: "http_headers", extraFields: { http_headers: "" } }),
    ).toThrow(/cannot be set/);
  });

  it("reserves only what the active branch builds", async () => {
    await bind({ urlKey: "httpUrl", extraFields: { type: "sse" } })(
      [entry("outbound", "http://hs/mcp")],
      ctx,
    );
    expect(readConfig(".bob/settings/mcp.json").mcpServers.outbound).toEqual({
      httpUrl: "http://hs/mcp",
      type: "sse",
    });
  });

  it("keeps headers alongside a urlKey entry", async () => {
    await bind({ urlKey: "httpUrl" })(
      [
        {
          kind: "mcp-entry",
          name: "outbound",
          url: "http://hs/mcp",
          headers: { "X-A": "1" },
        },
      ],
      ctx,
    );
    expect(readConfig(".bob/settings/mcp.json").mcpServers.outbound).toEqual({
      httpUrl: "http://hs/mcp",
      headers: { "X-A": "1" },
    });
  });

  /**
   * TEST_SCENARIO: Pi takes no MCP servers through ACP, so the session ref
   * and token reach it only as headers in its own file, each written as the
   * variable each pi process is started with, after the entry's own headers.
   * The platform's entry carries the ref, by which the platform server tells
   * Sessions apart; a Connection's entry marked for it carries the token and never the ref,
   * so the gateway's check decides its tool call for the people of the
   * Session the api-server signed it for, then removes it before the call
   * goes upstream. A session header a contribution names itself is replaced.
   */
  it("adds the ref to the platform entry and the token to every Connection's", async () => {
    const heard: unknown[] = [];
    await createMcpEntryPlugin({ onEntries: (e) => heard.push(e) }).bind!(
      "mcp-entry",
      {
        impl: "mcp-entry",
        path: "$HOME/.bob/settings/mcp.json",
        keyPath: "mcpServers",
        sessionRef: "${PLATFORM_SESSION_REF}",
        sessionToken: "${PLATFORM_SESSION_TOKEN}",
      },
    )(
      [
        {
          kind: "mcp-entry",
          name: "platform-outbound",
          url: "http://hs/mcp",
          headers: { "X-A": "1" },
        },
        {
          kind: "mcp-entry",
          name: "linear",
          url: "https://mcp.linear.app/mcp",
          carriesSessionToken: true,
        },
        {
          kind: "mcp-entry",
          name: "github",
          url: "https://api.githubcopilot.com/mcp",
          headers: { "X-Platform-Session-Ref": "forged" },
          carriesSessionToken: true,
        },
      ],
      ctx,
    );
    expect(readConfig(".bob/settings/mcp.json").mcpServers).toEqual({
      "platform-outbound": {
        type: "http",
        url: "http://hs/mcp",
        headers: {
          "X-A": "1",
          "x-platform-session-ref": "${PLATFORM_SESSION_REF}",
        },
      },
      linear: {
        type: "http",
        url: "https://mcp.linear.app/mcp",
        headers: { "x-platform-session-token": "${PLATFORM_SESSION_TOKEN}" },
      },
      github: {
        type: "http",
        url: "https://api.githubcopilot.com/mcp",
        headers: { "x-platform-session-token": "${PLATFORM_SESSION_TOKEN}" },
      },
    });
    expect(heard).toEqual([
      [
        {
          name: "platform-outbound",
          url: "http://hs/mcp",
          headers: { "X-A": "1" },
        },
        {
          name: "linear",
          url: "https://mcp.linear.app/mcp",
          carriesSessionToken: true,
        },
        {
          name: "github",
          url: "https://api.githubcopilot.com/mcp",
          headers: { "X-Platform-Session-Ref": "forged" },
          carriesSessionToken: true,
        },
      ],
    ]);
  });

  // TEST_SCENARIO: a harness without `sessionRef` and `sessionToken` bindings gets the ref and the token through the session/new of each Session instead, so the file's entries carry neither.
  it("writes no session header without session bindings", async () => {
    await bind({})([entry("linear", "https://mcp.linear.app/mcp")], ctx);
    expect(readConfig(".bob/settings/mcp.json").mcpServers.linear).toEqual({
      type: "http",
      url: "https://mcp.linear.app/mcp",
    });
  });

  it("preserves user-added servers and drops only its own stale entries", async () => {
    const handler = bind({ urlKey: "httpUrl" });
    await handler([entry("outbound", "http://hs/mcp")], ctx);
    const target = join(home, ".bob/settings/mcp.json");
    const onDisk = JSON.parse(readFileSync(target, "utf8"));
    onDisk.mcpServers["user-own"] = { command: "node", args: ["srv.mjs"] };
    writeFileSync(target, JSON.stringify(onDisk));

    await handler([entry("renamed", "http://hs/mcp2")], ctx);
    expect(readConfig(".bob/settings/mcp.json").mcpServers).toEqual({
      renamed: { httpUrl: "http://hs/mcp2" },
      "user-own": { command: "node", args: ["srv.mjs"] },
    });
  });

  /**
   * TEST_SCENARIO: Codex reads MCP servers only from `[mcp_servers.<name>]` in
   * its own config.toml, as `url` plus `http_headers`. The same file holds the
   * user's own settings and servers, so the driver must rewrite only its own
   * entries and keep every other key.
   */
  it("writes TOML entries in Codex's field names and keeps the rest of the file", async () => {
    const target = join(home, ".codex/config.toml");
    const handler = bind({
      path: "$HOME/.codex/config.toml",
      format: "toml",
      keyPath: "mcp_servers",
      urlKey: "url",
      headersKey: "http_headers",
    });
    await handler([entry("platform-outbound", "http://hs/mcp")], ctx);
    writeFileSync(
      target,
      'model = "gpt-5"\n' +
        readFileSync(target, "utf8") +
        '\n[mcp_servers.user-own]\ncommand = "node"\n',
    );

    await handler(
      [
        entry("platform-outbound", "http://hs/mcp"),
        {
          kind: "mcp-entry",
          name: "linear",
          url: "https://mcp.linear.app/mcp",
          headers: { Authorization: "Bearer dummy-placeholder" },
        },
      ],
      ctx,
    );
    expect(parseToml(readFileSync(target, "utf8"))).toEqual({
      model: "gpt-5",
      mcp_servers: {
        "platform-outbound": { url: "http://hs/mcp" },
        linear: {
          url: "https://mcp.linear.app/mcp",
          http_headers: { Authorization: "Bearer dummy-placeholder" },
        },
        "user-own": { command: "node" },
      },
    });

    await handler([entry("platform-outbound", "http://hs/mcp")], ctx);
    expect(parseToml(readFileSync(target, "utf8")).mcp_servers).toEqual({
      "platform-outbound": { url: "http://hs/mcp" },
      "user-own": { command: "node" },
    });
  });

  /**
   * TEST_SCENARIO: a Connection's entry carries the gateway's approval hold
   * window, so the harness waits for a held tool call instead of giving up
   * first. Each harness names the timeout its own way: Codex as
   * `tool_timeout_sec` in seconds, Claude Code as `timeout` in milliseconds.
   * An entry without the window, such as the platform's own, gets no timeout.
   */
  it("writes the tool timeout under the harness's own key and unit", async () => {
    const target = join(home, ".codex/config.toml");
    const linear: Contribution = {
      kind: "mcp-entry",
      name: "linear",
      url: "https://mcp.linear.app/mcp",
      toolTimeoutSeconds: 1800,
    };
    await bind({
      path: "$HOME/.codex/config.toml",
      format: "toml",
      keyPath: "mcp_servers",
      urlKey: "url",
      headersKey: "http_headers",
      toolTimeout: { key: "tool_timeout_sec", unit: "seconds" },
    })([entry("platform-outbound", "http://hs/mcp"), linear], ctx);
    expect(parseToml(readFileSync(target, "utf8")).mcp_servers).toEqual({
      "platform-outbound": { url: "http://hs/mcp" },
      linear: { url: "https://mcp.linear.app/mcp", tool_timeout_sec: 1800 },
    });

    await bind({
      path: "$HOME/.mcp.json",
      toolTimeout: { key: "timeout", unit: "milliseconds" },
    })([linear], ctx);
    expect(readConfig(".mcp.json").mcpServers).toEqual({
      linear: {
        type: "http",
        url: "https://mcp.linear.app/mcp",
        timeout: 1_800_000,
      },
    });
  });

  /**
   * TEST_SCENARIO: the target can be the harness's own config file, which the
   * user edits by hand. When it does not parse, the driver must fail and leave
   * the file as it is. Moving it aside and writing only the MCP entries would
   * silently drop the user's model, provider and profile settings.
   */
  it("fails and leaves an unparseable target untouched", async () => {
    const target = join(home, ".codex/config.toml");
    const handler = bind({
      path: "$HOME/.codex/config.toml",
      format: "toml",
      keyPath: "mcp_servers",
      urlKey: "url",
      headersKey: "http_headers",
    });
    await handler([entry("platform-outbound", "http://hs/mcp")], ctx);
    const broken = 'model = "gpt-5.5\n[mcp_servers.platform-outbound]\n';
    writeFileSync(target, broken);

    await expect(
      handler([entry("platform-outbound", "http://hs/mcp")], ctx),
    ).rejects.toThrow(/unparseable/);
    expect(readFileSync(target, "utf8")).toBe(broken);
  });
});
