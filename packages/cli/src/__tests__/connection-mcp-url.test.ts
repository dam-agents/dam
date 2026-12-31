// TEST_OVERVIEW: `dam connection connect <mcp-url>` reads the input flags of the MCP template it picks: --client-id and --client-secret reach an OAuth connection, --header-name and --value a connection with no auth. A flag the picked template does not take, a client secret with no client ID, or a header name with no value fails with an error that names it, before anything is created.
import { describe, expect, it, vi } from "vitest";
import type { ConnectionTemplateView } from "api-server-api";
import { buildConnectCommand } from "../modules/connection/commands/connect.js";
import { EXIT_INVALID_INPUT } from "../modules/shared/exit-codes.js";
import {
  captureOutput,
  deps,
  ok,
  output,
  run,
  view,
} from "./connection-commands.js";

captureOutput();

const MCP_OAUTH: ConnectionTemplateView = {
  id: "custom-mcp-oauth",
  name: "Custom MCP server (OAuth)",
  category: "mcp",
  isCustom: true,
  authKind: "oauth",
  inputs: [
    { name: "url", state: "required" },
    { name: "clientId", state: "optional" },
    { name: "clientSecret", state: "optional", secret: true },
  ],
};

const MCP_NONE: ConnectionTemplateView = {
  id: "custom-mcp-none",
  name: "Custom MCP server (no auth)",
  category: "mcp",
  isCustom: true,
  authKind: "none",
  inputs: [
    { name: "url", state: "required" },
    { name: "headerName", state: "optional" },
    { name: "value", state: "optional", secret: true },
  ],
};

const URL = "https://mcp.example.com/mcp";

function connect(discovered: "oauth" | "none" = "oauth") {
  const create = vi.fn(async () => ok({ id: "conn-mcp" }));
  const startOAuth = vi.fn(async () =>
    ok({ authUrl: "https://auth.example.com/authorize" }),
  );
  const command = buildConnectCommand(
    deps({
      listTemplates: async () => ok([MCP_OAUTH, MCP_NONE]),
      discoverMcp: async () => ok({ auth: discovered }),
      createConnection: create,
      startOAuth,
      getConnection: async () =>
        ok(view({ id: "conn-mcp", name: "example", category: "mcp" })),
    }),
  );
  return { command, create };
}

describe("dam connection connect <mcp-url> with OAuth", () => {
  // TEST_SCENARIO: an MCP server that knows only a specific OAuth client refuses DAM's own client ID, so the client ID and secret the user passes reach the created connection, which signs in with them.
  it("sends --client-id and --client-secret with the connection", async () => {
    const { command, create } = connect();
    await run(command, [
      URL,
      "--auth",
      "oauth",
      "--client-id",
      "https://example.com/client.json",
      "--client-secret",
      "s3cret",
      "--no-browser",
      "--timeout",
      "1",
    ]);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        templateId: "custom-mcp-oauth",
        authKind: "oauth",
        url: URL,
        clientId: "https://example.com/client.json",
        clientSecret: "s3cret",
      }),
    );
  });

  // TEST_SCENARIO: the auth mode found on the server picks the template when --auth is left out, and its flags still reach the connection.
  it("reads the flags of the template the server's auth picks", async () => {
    const { command, create } = connect("oauth");
    await run(command, [
      URL,
      "--client-id",
      "my-client",
      "--no-browser",
      "--timeout",
      "1",
    ]);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ authKind: "oauth", clientId: "my-client" }),
    );
  });

  // TEST_SCENARIO: a header or a value format means nothing to an MCP server that signs in with OAuth, so each is refused by name instead of being dropped, and nothing is created.
  it("refuses a flag the OAuth template does not take", async () => {
    const { command, create } = connect();
    await run(
      command,
      [URL, "--auth", "oauth", "--header-name", "X-Key", "--value", "k"],
      EXIT_INVALID_INPUT,
    );
    expect(output.stderr).toContain(
      "error: --header-name, --value do not apply to an MCP server with OAuth; it takes --client-id, --client-secret",
    );
    expect(output.stderr).toContain("hint: pass --auth none");
    expect(create).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the server drops a client secret that comes with no client ID, so the CLI refuses it instead.
  it("refuses --client-secret without --client-id", async () => {
    const { command, create } = connect();
    await run(
      command,
      [URL, "--auth", "oauth", "--client-secret", "s3cret"],
      EXIT_INVALID_INPUT,
    );
    expect(output.stderr).toContain("error: --client-secret needs --client-id");
    expect(create).not.toHaveBeenCalled();
  });
});

describe("dam connection connect <mcp-url> with no auth", () => {
  // TEST_SCENARIO: an MCP server that takes an API key in a header gets the header name and value the user passes, on a connection with no auth.
  it("sends --header-name and --value with the connection", async () => {
    const { command, create } = connect("none");
    await run(command, [URL, "--header-name", "X-API-Key", "--value", "k-1"]);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        templateId: "custom-mcp-none",
        authKind: "none",
        url: URL,
        headerName: "X-API-Key",
        value: "k-1",
      }),
    );
  });

  // TEST_SCENARIO: the header of an MCP server with no auth is sent as it is, so --value-format is refused by name, and so is an OAuth client, with a hint to pick OAuth.
  it("refuses a flag the no-auth template does not take", async () => {
    const { command, create } = connect("none");
    await run(
      command,
      [URL, "--auth", "none", "--value-format", "Bearer {value}"],
      EXIT_INVALID_INPUT,
    );
    expect(output.stderr).toContain(
      "error: --value-format does not apply to an MCP server with no auth; it takes --header-name, --value",
    );

    await run(command, [URL, "--client-id", "my-client"], EXIT_INVALID_INPUT);
    expect(output.stderr).toContain(
      "error: --client-id does not apply to an MCP server with no auth",
    );
    expect(output.stderr).toContain("hint: pass --auth oauth");
    expect(create).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the server injects a header only with both its name and its value, so one without the other fails instead of making a connection with no header.
  it("refuses a header name without its value, and the other way round", async () => {
    const { command, create } = connect("none");
    await run(command, [URL, "--header-name", "X-Key"], EXIT_INVALID_INPUT);
    expect(output.stderr).toContain(
      "error: pass both --header-name and --value, or neither",
    );
    await run(command, [URL, "--value", "k"], EXIT_INVALID_INPUT);
    expect(output.stderr).toContain(
      "error: pass both --header-name and --value, or neither",
    );
    expect(create).not.toHaveBeenCalled();
  });
});

describe("dam connection connect <mcp-url> with a provider flag", () => {
  // TEST_SCENARIO: the URL is the argument, and flags of other providers, such as --host or --env-name, mean nothing to an MCP server, so they are refused by name.
  it("refuses --url and other providers' flags", async () => {
    const { command, create } = connect("none");
    await run(
      command,
      [URL, "--url", "https://other.example.com"],
      EXIT_INVALID_INPUT,
    );
    expect(output.stderr).toContain("error: --url does not apply");
    expect(output.stderr).toContain("hint: the MCP server URL is the argument");

    await run(
      command,
      [URL, "--host", "api.example.com", "--env-name", "MCP_KEY"],
      EXIT_INVALID_INPUT,
    );
    expect(output.stderr).toContain(
      "error: --host, --env-name do not apply to an MCP server with no auth",
    );
    expect(create).not.toHaveBeenCalled();
  });
});
