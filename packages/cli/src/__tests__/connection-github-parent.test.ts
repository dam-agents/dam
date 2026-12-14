// TEST_OVERVIEW: A GitHub sign-in or GitHub App installation holds the credential and is connected whole. `dam connection connect github-app` creates the installation, shows what it reaches and how an agent gets it; an agent that asks for one names the repositories and permissions it asks for, which ride to the secret-entry page, and the command says whether that agent was given the installation. `grant` gives an account with everything it reaches and prints what the agent now reaches, so a grant that changes nothing for an agent with a scope is not read as full access. A name that a sign-in and a connection an earlier release made from it share means that connection; the sign-in is reached by its id. `reauth` of such a connection signs in again for its sign-in, and `update` points at the installation that holds its key.
import { describe, expect, it, vi } from "vitest";
import type {
  ConnectionTemplateView,
  GitHubAppInstallationProbe,
  GrantScope,
} from "api-server-api";
import type { AgentView } from "../modules/agent/domain/agent-view.js";
import { buildConnectCommand } from "../modules/connection/commands/connect.js";
import { buildGrantCommand } from "../modules/connection/commands/grant.js";
import { buildReauthCommand } from "../modules/connection/commands/reauth.js";
import { buildUpdateCommand } from "../modules/connection/commands/update.js";
import {
  resolveConnectionRef,
  unresolvedConnectionRef,
} from "../modules/connection/domain/connection-ref.js";
import { EXIT_INVALID_INPUT } from "../modules/shared/exit-codes.js";
import {
  app,
  captureOutput,
  type ConnectionStubs,
  deps,
  docsChild,
  FULL_SIGN_IN,
  fullChild,
  installation,
  ok,
  output,
  run,
  signIn,
} from "./connection-commands.js";

captureOutput();

const appProbe: GitHubAppInstallationProbe = {
  permissions: { contents: "write", issues: "write" },
  repositories: [{ id: 1, name: "api" }],
  repositorySelection: "selected",
};

const readFailed = {
  ok: false as const,
  error: { kind: "transport" as const, reason: "socket hang up" },
};

describe("connection refs", () => {
  /** TEST_SCENARIO: a sign-in and its first connection share a name, and the name means the connection, the one an agent can be granted. */
  it("resolves a shared name to the connection", () => {
    expect(resolveConnectionRef([signIn, fullChild], "github")?.id).toBe(
      "conn-gh",
    );
    expect(resolveConnectionRef([signIn, fullChild], "conn-signin")?.id).toBe(
      "conn-signin",
    );
    expect(resolveConnectionRef([signIn], "github")?.id).toBe("conn-signin");
  });

  /** TEST_SCENARIO: two sign-ins of one name and no connection of that name can't be told apart by name, so neither is picked and the error lists their ids. */
  it("picks no sign-in when several share the name", () => {
    const other = { ...signIn, id: "conn-signin2" };
    expect(resolveConnectionRef([signIn, other], "github")).toBeNull();
    expect(unresolvedConnectionRef([signIn, other], "github")).toContain(
      "pass the id of one: conn-signin, conn-signin2",
    );
  });
});

describe("dam connection connect github-app", () => {
  const appTemplate: ConnectionTemplateView = {
    id: "github-app",
    name: "GitHub App",
    category: "app",
    isCustom: false,
    authKind: "github-app",
    inputs: [
      { name: "appId", state: "required" },
      { name: "installationId", state: "required" },
      { name: "privateKey", state: "required", secret: true },
      { name: "repositories", state: "optional" },
      { name: "repositoryIds", state: "optional" },
      { name: "permissions", state: "optional" },
    ],
  };
  const inputs = [
    "github-app",
    "--app-id",
    "1",
    "--installation-id",
    "2",
    "--name",
    "my-app",
  ];

  const connect = (svc: ConnectionStubs) =>
    buildConnectCommand(
      deps({
        list: async () => ok([]),
        listTemplates: async () => ok([appTemplate]),
        probeGitHubApp: async () => ok(appProbe),
        getConnection: async () => ok(installation),
        ...svc,
      }),
    );

  /** TEST_SCENARIO: an installation is created whole, with no scope in the create input. The command shows what it reaches, says no agent holds it, and names the two commands that give it to an agent. */
  it("creates the installation whole and says how an agent gets it", async () => {
    const create = vi.fn(async () => ok({ id: "conn-inst" }));
    const out = await run(connect({ createConnection: create }), [
      ...inputs,
      "--private-key",
      "k",
    ]);
    expect(create).toHaveBeenCalledWith(
      expect.not.objectContaining({ repositories: expect.anything() }),
    );
    expect(out).toContain(
      "✓ Created the GitHub App installation my-app (conn-inst)",
    );
    expect(out).toContain("It reaches:\nInstallation:");
    expect(output.stderr).toContain("No agent holds it yet");
    expect(output.stderr).toContain(
      "dam connection scope conn-inst --agent <agent> --repositories <names> --permissions <pairs>",
    );
    expect(output.stderr).toContain(
      "dam connection grant <agent> --connection conn-inst   # everything it reaches",
    );
  });

  /** TEST_SCENARIO: an agent asks for an installation and names what it asks for. The repositories and permissions ride to the secret-entry page, where its owner sees them; once the key is saved the command says the agent holds the installation with that scope, and --json carries granted: true. */
  it("sends what an agent asks for to the page and reports the grant", async () => {
    const requestSecret = vi.fn(async () =>
      ok({ requestId: "req-1", url: "https://dam/secret", expiresAt: "" }),
    );
    const svc = {
      requestSecret,
      secretRequestStatus: async () =>
        ok({
          status: "saved" as const,
          connectionId: "conn-inst",
          granted: true,
        }),
    };
    const asked = [
      ...inputs,
      "--repositories",
      "api",
      "--permissions",
      "contents:read",
      "--no-browser",
    ];
    await run(connect(svc), asked);
    expect(requestSecret).toHaveBeenCalledWith({
      action: "create",
      connection: expect.objectContaining({
        repositories: "api",
        permissions: "contents:read",
      }),
    });
    expect(output.stdout).toContain(
      "✓ Created the GitHub App installation my-app (conn-inst)",
    );
    expect(output.stderr).toContain(
      "The agent that asked for it holds it now, with the scope it asked for.",
    );
    expect(output.stderr).not.toContain("No agent holds it yet");

    const json = await run(connect(svc), [...asked, "--json"]);
    expect(JSON.parse(json)).toMatchObject({
      ok: true,
      id: "conn-inst",
      isParent: true,
      granted: true,
    });
  });

  /** TEST_SCENARIO: an agent asks for an installation and names nothing, or its grant fails. The installation is saved and the agent holds nothing; the command says so and names how its owner gives it, instead of leaving the agent to find out at its first call. */
  it("says when the agent that asked was given nothing", async () => {
    await run(
      connect({
        requestSecret: async () =>
          ok({ requestId: "req-1", url: "https://dam/secret", expiresAt: "" }),
        secretRequestStatus: async () =>
          ok({
            status: "saved" as const,
            connectionId: "conn-inst",
            granted: false,
          }),
      }),
      [...inputs, "--no-browser"],
    );
    expect(output.stderr).toContain(
      "The agent that asked for it was given nothing.",
    );
    expect(output.stderr).toContain(
      "dam connection scope conn-inst --agent <agent>",
    );
  });

  /** TEST_SCENARIO: when the new installation can't be read back, the command still reports it as an installation and says the read failed. */
  it("reports the installation when it can't be read back", async () => {
    await run(
      connect({
        createConnection: async () => ok({ id: "conn-inst" }),
        getConnection: async () => readFailed,
      }),
      [...inputs, "--private-key", "k"],
    );
    expect(output.stdout).toContain(
      "✓ Created the GitHub App installation my-app (conn-inst)",
    );
    expect(output.stderr).toContain("couldn't read my-app back");
    expect(output.stderr).toContain("No agent holds it yet");
  });
});

describe("commands on a sign-in and its connections", () => {
  const SCOUT = "agent-00000000000000aa";
  const agents = {
    list: async () =>
      ok([{ id: SCOUT, name: "scout", channels: [] } as unknown as AgentView]),
  };
  const held = (scope?: GrantScope) => ({
    connectionId: "conn-signin",
    grantedAt: "2026-12-01T09:00:00Z",
    preferred: false,
    ...(scope && { scope }),
  });

  /** TEST_SCENARIO: granting a sign-in gives the agent everything it reaches. The command grants the sign-in itself, prints that as full access, and names the command that limits the agent, so full access is never a silent result. */
  it("gives a sign-in with everything it reaches, and says so", async () => {
    const existing = {
      connectionId: "conn-existing",
      grantedAt: "2026-11-01T09:00:00Z",
      preferred: false,
    };
    const updateAgentConnections = vi.fn(async () => ok(undefined));
    const agentGrants = vi
      .fn<NonNullable<ConnectionStubs["agentGrants"]>>()
      .mockResolvedValueOnce(ok([existing]))
      .mockResolvedValueOnce(ok([existing, held()]));
    const svc = {
      list: async () => ok([signIn]),
      updateAgentConnections,
      agentGrants,
    };
    const out = await run(buildGrantCommand(deps(svc, agents)), [
      "scout",
      "--connection",
      "conn-signin",
    ]);
    expect(updateAgentConnections).toHaveBeenCalledWith({
      agentId: SCOUT,
      grant: ["conn-signin"],
      revoke: [],
    });
    expect(out).toContain(
      `What scout reaches on GitHub:\n  github (conn-signin): ${FULL_SIGN_IN}\n`,
    );
    expect(output.stderr).toContain(
      "note: scout reaches everything the GitHub sign-in github reaches.",
    );
    expect(output.stderr).toContain(
      "dam connection scope github --agent scout --account <login> --repositories <names> --permissions <pairs>",
    );
  });

  /** TEST_SCENARIO: a grant never widens an agent that already holds the sign-in with a scope. The command prints the scope the server still stores, with no note about full access, and --json carries it as grantScopes. */
  it("prints the scope an agent keeps when it already holds the sign-in", async () => {
    const scope: GrantScope = {
      kind: "github-sign-in",
      scope: {
        targetId: 11,
        targetLogin: "acme",
        repositoryIds: [102],
        repositoryNames: ["web"],
      },
    };
    const svc = {
      list: async () => ok([signIn]),
      agentGrants: async () => ok([held(scope)]),
    };
    const out = await run(buildGrantCommand(deps(svc, agents)), [
      "scout",
      "--connection",
      "github",
    ]);
    expect(out).toContain(
      "  github (conn-signin): account acme; repos web; all perms\n",
    );
    expect(output.stderr).not.toContain("reaches everything");

    const json = await run(buildGrantCommand(deps(svc, agents)), [
      "scout",
      "--connection",
      "github",
      "--json",
    ]);
    expect(JSON.parse(json)).toMatchObject({
      ok: true,
      grantScopes: { "conn-signin": scope },
    });
  });

  /** TEST_SCENARIO: while a connection an earlier release made from a sign-in is still there, the name the two share means that connection, and the sign-in is reached by its id. */
  it("grants the connection a shared name means", async () => {
    const updateAgentConnections = vi.fn(async () => ok(undefined));
    const svc = {
      list: async () => ok([signIn, fullChild, docsChild]),
      updateAgentConnections,
    };
    await run(buildGrantCommand(deps(svc, agents)), [
      "scout",
      "--connection",
      "github",
    ]);
    expect(updateAgentConnections).toHaveBeenCalledWith({
      agentId: SCOUT,
      grant: ["conn-gh"],
      revoke: [],
    });
  });

  /** TEST_SCENARIO: a connection's token comes from its sign-in, so re-authenticating the connection signs in again for the sign-in, which renews every connection made from it. */
  it("re-authenticates a connection's sign-in", async () => {
    const startOAuth = vi.fn(async () => ok({ authUrl: "https://github" }));
    const out = await run(
      buildReauthCommand(
        deps({
          list: async () => ok([signIn, fullChild]),
          startOAuth,
          getConnection: async () =>
            ok({ ...signIn, connectedAt: "2026-10-26T10:00:00Z" }),
        }),
      ),
      ["github", "--no-browser", "--json"],
    );
    expect(startOAuth).toHaveBeenCalledWith("conn-signin");
    expect(JSON.parse(out)).toEqual({
      ok: true,
      id: "conn-signin",
      name: "github",
    });
  });

  /** TEST_SCENARIO: the installation holds the private key of every connection made from it, so `update` and `reauth` of such a connection point at the installation's id. */
  it("points a connection's key at its installation", async () => {
    const update = vi.fn();
    const svc = { list: async () => ok([installation, app]), update };
    await run(
      buildUpdateCommand(deps(svc)),
      ["my-app", "--value", "k"],
      EXIT_INVALID_INPUT,
    );
    expect(update).not.toHaveBeenCalled();
    expect(output.stderr).toContain(
      "made from the GitHub App installation my-app (conn-inst)",
    );
    expect(output.stderr).toContain("dam connection update conn-inst");

    await run(buildReauthCommand(deps(svc)), ["my-app"], EXIT_INVALID_INPUT);
    expect(output.stderr).toContain("dam connection update conn-inst");
  });
});
