// TEST_OVERVIEW: What one Agent reaches through a GitHub sign-in or App installation, set as the scope on that Agent's grant of the account. With --agent the scope command shows it; the scope flags a connection's scope takes set it, for that one Agent, and an Agent that does not hold the account is given it with the scope in one step. A flag left out keeps that part of the scope, a repository or an account the sign-in does not reach is refused, and a change that would leave no limit is refused. Full access is named with --full-access, and what the server stored is what the command reports.
import type { GrantScope } from "api-server-api";
import { describe, expect, it, vi } from "vitest";

import type { AgentView } from "../modules/agent/domain/agent-view.js";
import { buildScopeCommand } from "../modules/connection/commands/scope.js";
import type { AgentGrant } from "../modules/connection/domain/default-account.js";
import type { ConnectionService } from "../modules/connection/services/connection-service.js";
import { EXIT_INVALID_INPUT } from "../modules/shared/exit-codes.js";
import {
  captureOutput,
  deps,
  ok,
  output,
  probe,
  run,
  view,
} from "./connection-commands.js";

captureOutput();

const CODER = "agent-000000000000000c";
const coder: AgentView = {
  id: CODER,
  name: "coder",
  templateId: null,
  image: "",
  state: "running",
  channels: [],
};
const agents = { list: async () => ok([coder]) };

const signIn = view({
  id: "conn-signin",
  name: "github",
  templateId: "github",
  authKind: "oauth",
  isParent: true,
});
const installation = view({
  id: "conn-install",
  name: "acme-app",
  templateId: "github-app",
  authKind: "github-app",
  isParent: true,
});

const DOCS_READ: GrantScope = {
  kind: "github-sign-in",
  scope: {
    targetId: 42,
    targetLogin: "acme",
    repositoryIds: [7],
    repositoryNames: ["docs"],
    permissions: { contents: "read" },
  },
};

const grant = (connectionId: string, scope?: GrantScope): AgentGrant => ({
  connectionId,
  grantedAt: "2026-11-30T09:00:00Z",
  preferred: false,
  ...(scope && { scope }),
});

const service = (...reads: (readonly AgentGrant[])[]) => {
  const agentGrants = vi.fn<ConnectionService["agentGrants"]>();
  for (const read of reads) agentGrants.mockResolvedValueOnce(ok(read));
  return {
    list: async () => ok([signIn, installation]),
    agentGrants,
    setGrantScope: vi.fn(async () => ok(undefined)),
    probeGitHubUserToken: vi.fn(async () =>
      ok({
        installations: [
          {
            installationId: 100,
            targetId: 42,
            accountLogin: "acme",
            permissions: { contents: "write" },
            repositories: [
              { id: 7, name: "docs" },
              { id: 8, name: "web" },
            ],
            repositorySelection: "selected" as const,
          },
        ],
      }),
    ),
  };
};

const scope = (svc: Partial<ConnectionService>) =>
  buildScopeCommand(deps(svc, agents));

describe("dam connection scope --agent on a GitHub account", () => {
  // TEST_SCENARIO: an owner reads what one Agent reaches through the sign-in before changing anything: the account, repositories and permissions of that Agent's grant.
  it("shows what an agent reaches", async () => {
    const svc = service([grant("conn-signin", DOCS_READ)]);
    const out = await run(scope(svc), ["github", "--agent", "coder"]);
    expect(out).toContain("github (conn-signin) for coder:");
    expect(out).toContain("acme");
    expect(out).toContain("docs");
    expect(svc.setGrantScope).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the owner gives an Agent that does not hold the sign-in one repository with read access. The names are resolved against what the sign-in reaches, and the scope is sent for that Agent's grant in one call, which also grants the account.
  it("gives an agent the account with a scope in one step", async () => {
    const svc = service([], [grant("conn-signin", DOCS_READ)]);
    const out = await run(scope(svc), [
      "github",
      "--agent",
      "coder",
      "--account",
      "acme",
      "--repositories",
      "docs",
      "--permissions",
      "contents:read",
    ]);
    expect(svc.setGrantScope).toHaveBeenCalledExactlyOnceWith({
      agentId: CODER,
      connectionId: "conn-signin",
      scope: {
        kind: "github-sign-in",
        scope: {
          targetId: 42,
          repositoryIds: [7],
          permissions: { contents: "read" },
        },
      },
    });
    expect(out).toContain("✓ Set github (conn-signin) for coder:");
  });

  // TEST_SCENARIO: full access is named on purpose. For an Agent that holds the account it clears the scope of its grant.
  it("widens an agent to full access only with --full-access", async () => {
    const svc = service(
      [grant("conn-signin", DOCS_READ)],
      [grant("conn-signin")],
    );
    const out = await run(scope(svc), [
      "github",
      "--agent",
      "coder",
      "--full-access",
    ]);
    expect(svc.setGrantScope).toHaveBeenCalledExactlyOnceWith({
      agentId: CODER,
      connectionId: "conn-signin",
      scope: null,
    });
    expect(out).toContain(
      "✓ Set github (conn-signin) for coder: FULL ACCESS — every account, repository and permission the sign-in reaches",
    );
  });

  // TEST_SCENARIO: an Agent holds a sign-in and an installation with no scope on either grant. The command shows full access for each, in the words of its kind, never an empty scope.
  it("shows full access for a grant with no scope", async () => {
    const held = [grant("conn-signin"), grant("conn-install")];
    const svc = service(held, held);
    expect(await run(scope(svc), ["github", "--agent", "coder"])).toContain(
      "github (conn-signin) for coder: FULL ACCESS — every account, repository and permission the sign-in reaches",
    );
    expect(await run(scope(svc), ["acme-app", "--agent", "coder"])).toContain(
      "FULL ACCESS — the whole installation, every repository and permission",
    );
  });

  // TEST_SCENARIO: an Agent that does not hold the account has no grant to show or to clear; the command says so and names the plain grant that gives full access.
  it("refuses full access for an agent that does not hold the account", async () => {
    const svc = service([]);
    await run(
      scope(svc),
      ["github", "--agent", "coder", "--full-access"],
      EXIT_INVALID_INPUT,
    );
    expect(output.stderr).toContain("coder does not hold github");
    expect(output.stderr).toContain("dam connection grant");
    expect(svc.setGrantScope).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: an App installation's grant takes repositories and permissions, with no account to name.
  it("limits an agent on an App installation", async () => {
    const sent: GrantScope = {
      kind: "github-installation",
      scope: { repositories: ["api"], permissions: { issues: "write" } },
    };
    const svc = service([], [grant("conn-install", sent)]);
    await run(scope(svc), [
      "acme-app",
      "--agent",
      "coder",
      "--repositories",
      "api",
      "--permissions",
      "issues:write",
    ]);
    expect(svc.setGrantScope).toHaveBeenCalledExactlyOnceWith({
      agentId: CODER,
      connectionId: "conn-install",
      scope: sent,
    });
  });

  // TEST_SCENARIO: a flag left out keeps that part of the Agent's scope, so changing the permissions does not widen the repositories.
  it("keeps what no flag names", async () => {
    const svc = service(
      [grant("conn-signin", DOCS_READ)],
      [grant("conn-signin", DOCS_READ)],
    );
    await run(scope(svc), [
      "github",
      "--agent",
      "coder",
      "--permissions",
      "contents:write",
    ]);
    expect(svc.setGrantScope).toHaveBeenCalledExactlyOnceWith({
      agentId: CODER,
      connectionId: "conn-signin",
      scope: {
        kind: "github-sign-in",
        scope: {
          targetId: 42,
          repositoryIds: [7],
          permissions: { contents: "write" },
        },
      },
    });
  });

  // TEST_SCENARIO: with the app on more than one account, the command cannot guess which one the Agent should reach, so it asks and names them.
  it("asks for --account when the sign-in reaches several", async () => {
    const svc = {
      ...service([]),
      probeGitHubUserToken: vi.fn(async () => ok(probe)),
    };
    await run(
      scope(svc),
      ["github", "--agent", "coder", "--repositories", "api"],
      EXIT_INVALID_INPUT,
    );
    expect(output.stderr).toContain("pass --account");
    expect(output.stderr).toContain("acme, octo");
    expect(svc.setGrantScope).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a repository the account does not list is refused before anything is sent.
  it("refuses a repository the account doesn't have", async () => {
    const svc = service([]);
    await run(
      scope(svc),
      [
        "github",
        "--agent",
        "coder",
        "--account",
        "acme",
        "--repositories",
        "nope",
      ],
      EXIT_INVALID_INPUT,
    );
    expect(output.stderr).toContain("no repository 'nope'");
    expect(svc.setGrantScope).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: an empty flag lifts only its own limit. For an Agent limited on an installation by repositories alone, emptying them would leave no limit, which is full access under another name; the command refuses and points at --full-access.
  it("refuses a change that leaves an agent with no limit", async () => {
    const svc = service([
      grant("conn-install", {
        kind: "github-installation",
        scope: { repositories: ["api"] },
      }),
    ]);
    await run(
      scope(svc),
      ["acme-app", "--agent", "coder", "--repositories", ""],
      EXIT_INVALID_INPUT,
    );
    expect(output.stderr).toContain("--full-access");
    expect(svc.setGrantScope).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the scope is sent, but the grant cannot be read back. The command says so and shows what it sent, instead of printing a scope it did not read.
  it("says so when the grant can't be read back", async () => {
    const svc = service([grant("conn-signin", DOCS_READ)], []);
    const out = await run(scope(svc), [
      "github",
      "--agent",
      "coder",
      "--full-access",
    ]);
    expect(output.stderr).toContain(
      "couldn't read github back after changing it (its grant to the agent was not found)",
    );
    expect(out).toContain("FULL ACCESS");
  });
});
