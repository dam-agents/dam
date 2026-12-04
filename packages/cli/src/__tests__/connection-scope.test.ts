// TEST_OVERVIEW: What the CLI shows of a GitHub sign-in or GitHub App installation. It holds the credential and is connected whole; what an agent reaches through it is the scope on that agent's grant. `dam connection list` shows each account, listed for an agent with what that agent reaches, and under an account the connections an earlier release made from it, until the platform turns them into grants. `dam connection scope` shows what an account reaches and how an agent gets it, asks for --agent before it limits anything, and shows such a left-over connection without changing it. `dam connection connect github` connects the sign-in whole and refuses the flags that used to make a connection from it.
import { describe, expect, it, vi } from "vitest";
import type { ConnectionTemplateView, ConnectionView } from "api-server-api";
import type { AgentView } from "../modules/agent/domain/agent-view.js";
import { buildConnectCommand } from "../modules/connection/commands/connect.js";
import { buildListCommand } from "../modules/connection/commands/list.js";
import { buildScopeCommand } from "../modules/connection/commands/scope.js";
import type { ConnectionService } from "../modules/connection/services/connection-service.js";
import { EXIT_INVALID_INPUT } from "../modules/shared/exit-codes.js";
import {
  app,
  captureOutput,
  deps,
  docsChild,
  FULL_SIGN_IN,
  fullChild,
  installation,
  narrowedChild,
  ok,
  output,
  probe,
  run,
  signIn,
  slack,
  view,
} from "./connection-commands.js";

captureOutput();

describe("dam connection list", () => {
  const all = [fullChild, slack, app, signIn, docsChild, installation];

  /** TEST_SCENARIO: each GitHub sign-in and GitHub App installation is listed with the connections an earlier release made from it underneath, and says how many there are, so the user sees which rows share one credential and which are about to become grants. */
  it("shows each account with the connections made from it underneath", async () => {
    const out = await run(
      buildListCommand(deps({ list: async () => ok(all) })),
      [],
    );
    const lines = out.split("\n");
    expect(lines[0]).toMatch(/SCOPE/);
    const at = (id: string) => lines.findIndex((l) => l.startsWith(id));
    expect(lines[at("conn-signin")]).toMatch(
      /conn-signin\s+github\s.*GitHub sign-in \(2 made from it by an earlier release\)$/,
    );
    expect(at("conn-gh")).toBe(at("conn-signin") + 1);
    expect(lines[at("conn-gh")]).toMatch(/conn-gh\s+├─ github\s/);
    expect(at("conn-docs")).toBe(at("conn-signin") + 2);
    expect(lines[at("conn-docs")]).toMatch(
      /└─ github-docs\s.*account acme; repos web; all perms$/,
    );
    expect(at("conn-app")).toBe(at("conn-inst") + 1);
    expect(lines[at("conn-app")]).toMatch(
      /└─ my-app\s.*repos api; perms issues:write$/,
    );
    expect(lines[at("conn-slack")]).toMatch(/—$/);
  });

  /** TEST_SCENARIO: a left-over connection with full access says so in capitals with what it reaches, so it can't be mistaken for a limited one. */
  it("marks full access", async () => {
    const out = await run(
      buildListCommand(deps({ list: async () => ok(all) })),
      [],
    );
    const row = out.split("\n").find((l) => l.startsWith("conn-gh"));
    expect(row).toMatch(new RegExp(`${FULL_SIGN_IN}$`));
  });

  /** TEST_SCENARIO: an account nothing was made from is named by its kind alone, with no word about granting, and a left-over connection whose account is not in the list prints as an ordinary row. */
  it("shows an account alone and a connection without its account", async () => {
    const out = await run(
      buildListCommand(
        deps({ list: async () => ok([{ ...signIn, id: "conn-bare" }, app]) }),
      ),
      [],
    );
    const lines = out.split("\n");
    expect(lines.find((l) => l.startsWith("conn-bare"))).toMatch(
      /GitHub sign-in$/,
    );
    expect(lines.find((l) => l.startsWith("conn-app"))).toMatch(
      /^conn-app\s+my-app\s/,
    );
  });

  /** TEST_SCENARIO: listed for an agent, an account's SCOPE is what that agent reaches through it: the scope on its grant, or FULL ACCESS for a grant with none. --json carries the same as `grantScope`, null for full access. */
  it("shows what an agent reaches through each account it holds", async () => {
    const agents = {
      list: async () =>
        ok([
          {
            id: "agent-00000000000000aa",
            name: "scout",
            channels: [],
          } as unknown as AgentView,
        ]),
    };
    const docs = {
      kind: "github-sign-in" as const,
      scope: {
        targetId: 11,
        targetLogin: "acme",
        repositoryIds: [102] as [number],
        repositoryNames: ["web"] as [string],
        permissions: { contents: "read" },
      },
    };
    const svc = {
      list: async () => ok([signIn, installation]),
      agentGrants: async () =>
        ok([
          {
            connectionId: "conn-signin",
            grantedAt: "2026-12-01T09:00:00Z",
            preferred: false,
            scope: docs,
          },
          {
            connectionId: "conn-inst",
            grantedAt: "2026-12-01T09:00:00Z",
            preferred: false,
          },
        ]),
    };
    const out = await run(buildListCommand(deps(svc, agents)), ["scout"]);
    const lines = out.split("\n");
    expect(lines.find((l) => l.startsWith("conn-signin"))).toContain(
      "account acme; repos web; perms contents:read",
    );
    expect(lines.find((l) => l.startsWith("conn-inst"))).toContain(
      "FULL ACCESS — the whole installation, every repository and permission",
    );

    const rows = JSON.parse(
      await run(buildListCommand(deps(svc, agents)), ["scout", "--json"]),
    ) as (ConnectionView & { grantScope?: unknown })[];
    expect(rows.find((r) => r.id === "conn-signin")!.grantScope).toEqual(docs);
    expect(rows.find((r) => r.id === "conn-inst")!.grantScope).toBeNull();
  });

  /** TEST_SCENARIO: --json carries one `scope` shape for a connection made from a sign-in and one made from an App installation, with an explicit `fullAccess: true`; a sign-in or installation carries `isParent` and no scope, and a connection that can't be limited none. */
  it("adds scope to --json", async () => {
    const out = await run(
      buildListCommand(
        deps({
          list: async () =>
            ok([fullChild, app, slack, narrowedChild, signIn, docsChild]),
        }),
      ),
      ["--json"],
    );
    const rows = JSON.parse(out) as (ConnectionView & { scope?: unknown })[];
    expect(rows[0]!.scope).toEqual({ restricted: false, fullAccess: true });
    expect(rows[1]!.scope).toEqual({
      restricted: true,
      repositories: ["api"],
      permissions: { issues: "write" },
    });
    expect(rows[2]!.scope).toBeUndefined();
    expect(rows[3]!.scope).toEqual({
      restricted: true,
      account: "acme",
      accountId: 11,
      repositoryIds: [101],
      permissions: { contents: "read" },
    });
    expect(rows[3]!.parentId).toBe("conn-signin");
    expect(rows[4]!.scope).toBeUndefined();
    expect(rows[4]!.isParent).toBe(true);
    expect(rows[5]!.scope).toEqual({
      restricted: true,
      account: "acme",
      accountId: 11,
      repositories: ["web"],
      repositoryIds: [102],
    });
  });
});

describe("dam connection scope", () => {
  const scope = (svc: Partial<ConnectionService>) =>
    buildScopeCommand(deps(svc));

  /** TEST_SCENARIO: a connection an earlier release made from a sign-in is shown with its scope and what its sign-in reaches, and the command says it can no longer be changed. The name the sign-in and that connection share means the connection. */
  it("shows a connection an earlier release made, and changes nothing", async () => {
    const setGrantScope = vi.fn();
    const out = await run(
      scope({
        list: async () => ok([signIn, fullChild]),
        probeGitHubUserToken: async () => ok(probe),
        setGrantScope,
      }),
      ["github"],
    );
    expect(setGrantScope).not.toHaveBeenCalled();
    expect(out).toContain(`github (conn-gh): ${FULL_SIGN_IN}`);
    expect(out).toContain(
      "Made from the GitHub sign-in github (conn-signin) by an earlier release.",
    );
    expect(out).toContain("Account acme:");
    expect(out).toContain("api (101), web (102)");
    expect(out).toContain("contents:write, pull_requests:write");
    expect(output.stderr).toContain("can no longer be changed");
  });

  /** TEST_SCENARIO: nothing changes a connection an earlier release made, from a sign-in or from an installation: the scope flags and --full-access are refused before anything is read from GitHub, and the command says where the choice moved, the agent's grant of the account. */
  it("refuses to change a connection an earlier release made", async () => {
    const probeFn = vi.fn();
    await run(
      scope({
        list: async () => ok([signIn, fullChild]),
        probeGitHubUserToken: probeFn,
      }),
      ["github", "--account", "acme", "--repositories", "api"],
      EXIT_INVALID_INPUT,
    );
    expect(probeFn).not.toHaveBeenCalled();
    expect(output.stderr).toContain(
      "github (conn-gh) was made by an earlier release from the GitHub sign-in github (conn-signin) and can no longer be changed",
    );
    expect(output.stderr).toContain(
      "dam connection scope conn-signin --agent <agent> --account <login>",
    );

    await run(
      scope({ list: async () => ok([installation, app]) }),
      ["my-app", "--full-access"],
      EXIT_INVALID_INPUT,
    );
    expect(output.stderr).toContain(
      "from the GitHub App installation my-app (conn-inst) and can no longer be changed",
    );
    expect(output.stderr).toContain(
      "dam connection scope conn-inst --agent <agent> --repositories <names>",
    );
  });

  /** TEST_SCENARIO: --clear used to widen a connection to everything; an agent that still passes it is told to choose --full-access, and nothing is read. */
  it("refuses --clear and points at --full-access", async () => {
    const list = vi.fn();
    await run(scope({ list }), ["github", "--clear"], EXIT_INVALID_INPUT);
    expect(list).not.toHaveBeenCalled();
    expect(output.stderr).toContain("pass --full-access");
  });

  /** TEST_SCENARIO: full access and a limit contradict each other, so the command refuses both together before it reads anything. */
  it("refuses --full-access with a scope flag", async () => {
    const list = vi.fn();
    await run(
      scope({ list }),
      ["github", "--full-access", "--repositories", "api"],
      EXIT_INVALID_INPUT,
    );
    expect(list).not.toHaveBeenCalled();
    expect(output.stderr).toContain("--full-access can't be combined");
  });

  /** TEST_SCENARIO: only GitHub sign-ins, GitHub App installations and MCP connections have a scope or tool access; any other connection is refused. */
  it("refuses a connection that has neither a scope nor tool access", async () => {
    const linear = view({
      id: "conn-linear",
      name: "linear",
      templateId: "linear",
    });
    await run(
      scope({ list: async () => ok([linear]) }),
      ["linear", "--repositories", "api"],
      EXIT_INVALID_INPUT,
    );
    expect(output.stderr).toContain("only those have a scope or tool access");
  });

  /** TEST_SCENARIO: an account shows what it reaches and the two commands that give it to an agent, with a scope or whole. Connections an earlier release made from it are listed while there are any, and not mentioned once there are none. */
  it("shows an account, what it reaches and how an agent gets it", async () => {
    const out = await run(
      scope({
        list: async () => ok([signIn, fullChild, docsChild]),
        probeGitHubUserToken: async () => ok(probe),
      }),
      ["conn-signin"],
    );
    expect(out).toContain("github (conn-signin): GitHub sign-in\n");
    expect(out).toContain(
      "Connections an earlier release made from it, each becoming a grant:",
    );
    expect(out).toContain(`  github (conn-gh): ${FULL_SIGN_IN}`);
    expect(out).toContain(
      "  github-docs (conn-docs): account acme; repos web; all perms",
    );
    expect(out).toContain("It reaches:\nAccount acme:");
    expect(output.stderr).toContain(
      "dam connection scope conn-signin --agent <agent> --account <login> --repositories <names> --permissions <pairs>",
    );
    expect(output.stderr).toContain(
      "dam connection grant <agent> --connection conn-signin",
    );

    const alone = await run(
      scope({
        list: async () => ok([signIn]),
        probeGitHubUserToken: async () => ok(probe),
      }),
      ["github"],
    );
    expect(alone).toContain("github (conn-signin): GitHub sign-in\n");
    expect(alone).not.toContain("earlier release");
  });

  /** TEST_SCENARIO: what an account reaches is set for one agent at a time, on that agent's grant. The scope flags without --agent are refused before GitHub is asked, and the command says to pass --agent. */
  it("asks for --agent before it limits an account", async () => {
    const probeFn = vi.fn();
    const setGrantScope = vi.fn();
    await run(
      scope({
        list: async () => ok([signIn]),
        probeGitHubUserToken: probeFn,
        setGrantScope,
      }),
      ["conn-signin", "--repositories", "api"],
      EXIT_INVALID_INPUT,
    );
    expect(probeFn).not.toHaveBeenCalled();
    expect(setGrantScope).not.toHaveBeenCalled();
    expect(output.stderr).toContain(
      "github (conn-signin) is a GitHub sign-in: what it reaches is set for one agent at a time; pass --agent <agent>",
    );
  });
});

describe("dam connection connect github", () => {
  const githubTemplate: ConnectionTemplateView = {
    id: "github",
    name: "GitHub",
    category: "app",
    isCustom: false,
    authKind: "oauth",
    inputs: [],
  };

  const connect = (svc: Partial<ConnectionService>) =>
    buildConnectCommand(
      deps({
        list: async () => ok([]),
        listTemplates: async () => ok([githubTemplate]),
        createConnection: async () => ok({ id: "conn-signin" }),
        startOAuth: async () =>
          ok({ authUrl: "https://github.com/login", state: "st-1" }),
        finishOAuth: async () => ok(undefined),
        probeGitHubUserToken: async () => ok(probe),
        getConnection: async () => ok(signIn),
        ...svc,
      }),
    );

  /** TEST_SCENARIO: a sign-in is connected whole. After consent the command shows what it reaches, says no agent holds it, and names the two commands that give it to an agent; --json carries the same as isParent and available. */
  it("connects the sign-in whole and says how an agent gets it", async () => {
    const out = await run(connect({}), ["github", "--no-browser"]);
    expect(out).toContain(
      "✓ Connected the GitHub sign-in github (conn-signin)",
    );
    expect(out).toContain("It reaches:\nAccount acme:");
    expect(output.stderr).toContain("No agent holds it yet");
    expect(output.stderr).toContain(
      "dam connection scope conn-signin --agent <agent> --account <login> --repositories <names> --permissions <pairs>",
    );
    expect(output.stderr).toContain(
      "dam connection grant <agent> --connection conn-signin   # everything it reaches",
    );

    const json = await run(connect({}), ["github", "--no-browser", "--json"]);
    expect(JSON.parse(json)).toMatchObject({
      ok: true,
      id: "conn-signin",
      isParent: true,
      available: probe,
    });
    expect(JSON.parse(json)).not.toHaveProperty("scope");
  });

  /** TEST_SCENARIO: --from, --account and --full-access used to make a connection from a sign-in or installation. Each is refused before anything is read or created, and the error says where the choice moved: the agent's grant. */
  it("refuses the flags that made a connection from an account", async () => {
    const cases = [
      ["--from", "github", "--repositories", "web"],
      ["github", "--account", "acme"],
      ["github", "--full-access"],
    ];
    for (const args of cases) {
      const listTemplates = vi.fn();
      const create = vi.fn();
      await run(
        connect({ listTemplates, createConnection: create }),
        args,
        EXIT_INVALID_INPUT,
      );
      expect(listTemplates).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(output.stderr).toMatch(/^error: --[a-z-]+ is gone: /);
      expect(output.stderr).toContain(
        "dam connection scope <sign-in or installation> --agent <agent>",
      );
    }
  });

  /** TEST_SCENARIO: a sign-in is connected whole, so the repository and permission flags do not limit it; they are refused before the sign-in is created, with the command that limits one agent. */
  it("refuses a scope on the sign-in itself", async () => {
    const create = vi.fn();
    await run(
      connect({ createConnection: create }),
      ["github", "--repositories", "api", "--no-browser"],
      EXIT_INVALID_INPUT,
    );
    expect(create).not.toHaveBeenCalled();
    expect(output.stderr).toContain("a GitHub sign-in is connected whole");
    expect(output.stderr).toContain("--agent <agent>");
  });

  /** TEST_SCENARIO: a second sign-in made without --name takes the next free name, so it never collides with a connection the user has. */
  it("takes the next free name", async () => {
    const create = vi.fn(async () => ok({ id: "conn-signin" }));
    await run(
      connect({
        list: async () => ok([signIn, fullChild]),
        createConnection: create,
      }),
      ["github", "--no-browser", "--json"],
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ name: "github-2" }),
    );
  });
});
