// @vitest-environment happy-dom
// TEST_OVERVIEW: a GitHub sign-in or App installation that one Agent holds. On the Agent's Connections it is a row of its own that says what the Agent reaches through it, the account, repositories and permissions of the grant's scope or full access, and the owner changes that in a dialog that saves the scope on this Agent's grant. When GitHub refused to renew the token for that scope, the row warns so. A sub-agent's row says what it reaches, which is what its parent reaches, and has no Change. Adding one to an Agent goes through the same dialog, so the Agent gets it with the scope chosen, or with full access named on purpose.
import type { ConnectionView, GrantScope } from "api-server-api";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GrantDetails } from "../../modules/connections/components/default-accounts-callout.js";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const server = vi.hoisted(() => ({ saved: [] as unknown[] }));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: unknown }) => children,
}));
vi.mock("../../modules/features/api/queries.js", () => ({
  useFeatures: () => ({ data: {} }),
}));
vi.mock("../../modules/connections/components/connection-icon.js", () => ({
  ConnectionIcon: () => null,
}));
vi.mock("../../modules/connections/api/mutations.js", () => {
  const idle = { isPending: false, isError: false, error: null };
  return {
    useSetGrantToolAccess: () => ({ ...idle, mutateAsync: async () => {} }),
    useRefreshConnectionTools: () => ({
      ...idle,
      data: undefined,
      mutate: () => {},
    }),
    useSetGrantScope: () => ({
      ...idle,
      mutateAsync: async (vars: unknown) => {
        server.saved.push(vars);
      },
    }),
    useProbeGitHubUserToken: () => ({
      ...idle,
      data: {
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
            repositorySelection: "selected",
          },
        ],
      },
      mutate: () => {},
    }),
    useProbeGitHubAppInstallationForConnection: () => ({
      ...idle,
      data: undefined,
      mutate: () => {},
    }),
  };
});
vi.mock(
  "../../modules/connections/hooks/use-connection-maintenance.js",
  () => ({
    useConnectionMaintenance: () => ({
      rowActions: () => undefined,
      updating: null,
      closeUpdate: () => {},
    }),
  }),
);

const { GrantedConnectionsPanel } =
  await import("../../modules/sandboxes/components/granted-connections-panel.js");
const { GrantGithubScopeDialog } =
  await import("../../modules/connections/components/grant-github-scope-dialog.js");
const { githubGrantReach, installationGrantScope, signInGrantScope } =
  await import("../../modules/connections/lib/github-grant-scope.js");

const SIGN_IN = {
  id: "conn-signin",
  ownerId: "me",
  name: "github",
  templateId: "github",
  category: "app",
  authKind: "oauth",
  status: "active",
  contributions: [],
  hosts: [],
  accountLabel: "octocat",
  isParent: true,
} as unknown as ConnectionView;

const SCOPE: GrantScope = {
  kind: "github-sign-in",
  scope: {
    targetId: 42,
    targetLogin: "acme",
    repositoryIds: [7],
    repositoryNames: ["docs"],
    permissions: { contents: "read" },
  },
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  server.saved.length = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const byTestId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function panel(
  scope: GrantScope | undefined,
  owner = true,
  tokenRefused = false,
  subAgent = false,
) {
  const grants = new Map<string, GrantDetails>([
    [
      SIGN_IN.id,
      {
        grantedAt: "2026-11-30T00:00:00Z",
        preferred: false,
        ...(scope ? { scope } : {}),
        ...(tokenRefused ? { tokenRefused: true as const } : {}),
      },
    ],
  ]);
  return createElement(GrantedConnectionsPanel, {
    groups: [
      {
        provider: { id: "github", title: "GitHub", iconSlug: "github" },
        connections: [SIGN_IN],
        templates: [],
      },
    ],
    granted: [SIGN_IN],
    templateById: new Map(),
    onToggleGrant: () => {},
    onOpenCatalog: () => {},
    grants,
    ...(owner
      ? {
          toolAccessFor: {
            id: "agent-docs",
            name: "Docs writer",
            ...(subAgent && { subAgent: true }),
          },
        }
      : {}),
  } as unknown as Parameters<typeof GrantedConnectionsPanel>[0]);
}

describe("the scope a grant carries", () => {
  // TEST_SCENARIO: what the owner chose in the dialog becomes the grant's scope: ids and permissions as GitHub reads them, with nothing empty in it, and full access is no scope at all.
  it("is built from the dialog's choice, and full access is none", () => {
    expect(
      signInGrantScope({
        targetId: 42,
        repositoryIds: "7 8",
        permissions: "contents:read issues:write",
      }),
    ).toEqual({
      kind: "github-sign-in",
      scope: {
        targetId: 42,
        repositoryIds: [7, 8],
        permissions: { contents: "read", issues: "write" },
      },
    });
    expect(signInGrantScope({ targetId: 42 })).toEqual({
      kind: "github-sign-in",
      scope: { targetId: 42 },
    });
    expect(signInGrantScope({ fullAccess: true })).toBeNull();
    expect(
      installationGrantScope({ repositories: "docs web", permissions: "" }),
    ).toEqual({
      kind: "github-installation",
      scope: { repositories: ["docs", "web"] },
    });
    expect(installationGrantScope({ fullAccess: true })).toBeNull();
  });

  // TEST_SCENARIO: the row reads a scope the way a connection made from the sign-in reads its own, and a grant with no scope says full access and what that reaches.
  it("reads as an account, repositories and permissions, or as full access", () => {
    expect(githubGrantReach(SIGN_IN, SCOPE).text).toContain("acme");
    expect(githubGrantReach(SIGN_IN, SCOPE).text).toContain("docs");
    expect(githubGrantReach(SIGN_IN, undefined).text).toBe(
      "Full access — everything the app can reach on every account",
    );
  });
});

describe("a GitHub sign-in on an Agent's Connections", () => {
  // TEST_SCENARIO: the sign-in the Agent holds is a row of its own, not a card of connections made from it; it says what this Agent reaches and offers the owner Change.
  it("is a row that says what the Agent reaches, with Change for the owner", () => {
    act(() => root.render(panel(SCOPE)));
    expect(byTestId(`connection-parent-${SIGN_IN.id}`)).toBeNull();
    expect(byTestId(`connection-scope-${SIGN_IN.id}`)!.textContent).toContain(
      "acme",
    );
    expect(byTestId(`grant-scope-${SIGN_IN.id}`)!.textContent).toBe("Change");
  });

  // TEST_SCENARIO: someone who may not change the Agent's Connections reads the same line with no button.
  it("shows the line without Change to anyone but the owner", () => {
    act(() => root.render(panel(undefined, false)));
    expect(byTestId(`connection-scope-${SIGN_IN.id}`)!.textContent).toContain(
      "Full access",
    );
    expect(byTestId(`grant-scope-${SIGN_IN.id}`)).toBeNull();
  });

  // TEST_SCENARIO: the Agent is a sub-agent, which holds the sign-in as its parent holds it. Its owner reads what it reaches, the scope of its parent's grant, and gets no Change: the server refuses a scope set on a sub-agent's grant.
  it("shows the line without Change to the owner of a sub-agent", () => {
    act(() => root.render(panel(SCOPE, true, false, true)));
    expect(byTestId(`connection-scope-${SIGN_IN.id}`)!.textContent).toContain(
      "acme",
    );
    expect(byTestId(`grant-scope-${SIGN_IN.id}`)).toBeNull();
  });

  // TEST_SCENARIO: GitHub refused to renew the token for this Agent's scope. The row says so beside the name and keeps Change, where the owner picks what GitHub still allows; a grant whose token renews shows no warning.
  it("warns when GitHub refused the Agent's access, and keeps Change", () => {
    act(() => root.render(panel(SCOPE, true, true)));
    expect(byTestId(`grant-refused-${SIGN_IN.id}`)!.textContent).toBe(
      "GitHub refused this access",
    );
    expect(byTestId(`grant-scope-${SIGN_IN.id}`)!.textContent).toBe("Change");

    act(() => root.render(panel(SCOPE)));
    expect(byTestId(`grant-refused-${SIGN_IN.id}`)).toBeNull();
  });

  // TEST_SCENARIO: the owner opens Change on a narrowed grant and picks full access; Save sends this Agent's grant with no scope.
  it("widens to full access only when the owner picks it", async () => {
    act(() => root.render(panel(SCOPE)));
    act(() => byTestId(`grant-scope-${SIGN_IN.id}`)!.click());
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain(
      "What Docs writer reaches on GitHub",
    );
    act(() => byTestId("grant-github-scope-full-access")!.click());
    await act(async () => byTestId("grant-github-scope-submit")!.click());
    expect(server.saved).toEqual([
      { agentId: "agent-docs", connectionId: SIGN_IN.id, scope: null },
    ]);
  });
});

describe("adding a GitHub sign-in to an Agent", () => {
  const dialog = (onGrantFull: () => void) =>
    createElement(GrantGithubScopeDialog, {
      agent: { id: "agent-docs", name: "Docs writer" },
      connection: SIGN_IN,
      onGrantFull,
      onClose: () => {},
    });

  // TEST_SCENARIO: nothing is chosen for the Agent yet, so the dialog cannot add the sign-in until the owner chooses a scope or names full access.
  it("adds nothing until a scope or full access is chosen", () => {
    act(() => root.render(dialog(() => {})));
    const submit = byTestId("grant-github-scope-submit")!;
    expect(submit.textContent).toBe("Add to agent");
    expect(submit.hasAttribute("disabled")).toBe(true);
  });

  // TEST_SCENARIO: the owner names full access; the sign-in is added as a plain grant, which carries no scope.
  it("adds the sign-in with full access when the owner names it", async () => {
    const onGrantFull = vi.fn();
    act(() => root.render(dialog(onGrantFull)));
    act(() => byTestId("grant-github-scope-full-access")!.click());
    await act(async () => byTestId("grant-github-scope-submit")!.click());
    expect(onGrantFull).toHaveBeenCalledOnce();
    expect(server.saved).toEqual([]);
  });

  // TEST_SCENARIO: a starter kit's setup chooses what an Agent that does not exist yet reaches. The dialog hands the choice to the setup and sends nothing to the server, since there is no Agent to grant to yet; the setup grants the account with that choice when it creates the Agent.
  it("hands the choice to a setup whose agent does not exist yet", async () => {
    const chosen: unknown[] = [];
    const onGrantFull = vi.fn();
    act(() =>
      root.render(
        createElement(GrantGithubScopeDialog, {
          agent: { id: "", name: "the new agent" },
          connection: SIGN_IN,
          onGrantFull,
          onChoose: (scope) => chosen.push(scope),
          onClose: () => {},
        }),
      ),
    );
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain(
      "What the new agent reaches on GitHub",
    );
    act(() => byTestId("grant-github-scope-full-access")!.click());
    await act(async () => byTestId("grant-github-scope-submit")!.click());
    expect(chosen).toEqual([null]);
    expect(onGrantFull).not.toHaveBeenCalled();
    expect(server.saved).toEqual([]);
  });
});
