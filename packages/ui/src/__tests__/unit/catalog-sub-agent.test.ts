// @vitest-environment happy-dom
// TEST_OVERVIEW: what the connection catalog adds to a sub-agent, which holds a Connection only as its parent holds it. For an Agent with no parent the catalog first asks what the Agent reaches through a GitHub sign-in; for a sub-agent it asks nothing and adds the sign-in as it is, and the server then holds it for the sub-agent as its parent holds it. A Connection made in the catalog is added to an Agent with no parent at once; a sub-agent's parent does not hold it yet, so the catalog adds nothing and says only that it was created.
import type { ConnectionView } from "api-server-api";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const toasts = vi.hoisted(() => vi.fn());
const SIGN_IN = vi.hoisted(
  () =>
    ({
      id: "conn-sign-in",
      ownerId: "me",
      name: "github",
      templateId: "github",
      category: "app",
      status: "active",
      authKind: "oauth",
      contributions: [],
      hosts: ["api.github.com"],
      accountLabel: "octocat",
      isParent: true,
    }) as unknown as ConnectionView,
);

vi.mock("../../brand.js", () => ({ getBrand: () => ({ name: "Acme" }) }));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../modules/features/api/queries.js", () => ({
  useFeatures: () => ({ data: {} }),
}));
vi.mock("../../modules/connections/api/queries.js", () => ({
  useAppConnections: () => ({ data: [SIGN_IN] }),
  fetchConnection: async () => SIGN_IN,
  useGitHubAppInstallations: () => ({
    isPending: false,
    isError: false,
    error: null,
    data: { accounts: [] },
  }),
}));
vi.mock("../../modules/satellites/api/queries.js", () => ({
  NO_SATELLITES: [],
  useSatellites: () => ({ data: [] }),
}));
vi.mock(
  "../../modules/satellites/components/catalog-satellites-pane.js",
  () => ({ CatalogSatellitesPane: () => null }),
);
vi.mock("../../modules/connections/hooks/use-catalog-groups.js", () => ({
  useCatalogGroups: () => ({
    byTab: new Map([
      [
        "apps",
        [
          {
            provider: { id: "github", title: "GitHub", iconSlug: "github" },
            templates: [{ id: "github" }],
            connections: [SIGN_IN],
          },
        ],
      ],
    ]),
    templateById: new Map(),
    loading: false,
  }),
}));
vi.mock(
  "../../modules/connections/hooks/use-connection-maintenance.js",
  () => ({
    useConnectionMaintenance: () => ({
      rowActions: () => undefined,
      updating: null,
      movingHost: null,
    }),
  }),
);
vi.mock("../../modules/connections/hooks/use-disconnect-connection.js", () => ({
  useDisconnectConnection: () => ({
    confirmAndDelete: async () => false,
    deletingId: null,
  }),
}));
vi.mock("@/lib/toast", () => ({ emitToast: toasts }));
vi.mock("../../modules/connections/components/catalog-create-pane.js", () => ({
  CatalogCreatePane: ({ onCreated }: { onCreated: (id: string) => void }) =>
    createElement(
      "button",
      { "data-testid": "create", onClick: () => onCreated("conn-new") },
      "Create",
    ),
}));
vi.mock(
  "../../modules/connections/components/catalog-mcp-create-pane.js",
  () => ({ McpCreatePane: () => null }),
);
vi.mock(
  "../../modules/connections/components/connection-update-credential-dialog.js",
  () => ({ ConnectionMaintenanceDialog: () => null }),
);
vi.mock(
  "../../modules/connections/components/grant-github-scope-dialog.js",
  () => ({
    GrantGithubScopeDialog: ({ agent }: { agent: { name: string } }) =>
      createElement(
        "p",
        { "data-testid": "asked-what-it-reaches" },
        agent.name,
      ),
  }),
);

const { ConnectionCatalogModal } =
  await import("../../modules/connections/components/connection-catalog-modal.js");

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLDivElement;
let root: Root;
const granted = vi.fn();

interface Agent {
  id: string;
  name: string;
  subAgent?: boolean;
}

/* UNIT_BOUNDARY_DESCRIPTION: opens the catalog of one Agent anew, so nothing of a catalog opened before it is left. */
const open = (agent: Agent) => {
  act(() => root.render(null));
  act(() =>
    root.render(
      createElement(ConnectionCatalogModal, {
        onClose: () => {},
        sandbox: {
          grantedIds: new Set<string>(),
          onToggleGrant: granted,
          onRevoke: () => {},
          scopeFor: agent,
        },
      }),
    ),
  );
};

const byTestId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function addSignInTo(agent: Agent) {
  open(agent);
  await act(async () => byTestId(`catalog-add-${SIGN_IN.id}`)!.click());
}

async function createIn(agent: Agent) {
  open(agent);
  await act(async () => byTestId("catalog-new-github")!.click());
  await act(async () => byTestId("create")!.click());
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
});

describe("adding a GitHub sign-in from the catalog", () => {
  // TEST_SCENARIO: builder has no parent, so Add to agent first asks its owner what builder reaches through the sign-in, and adds nothing yet. tester is a sub-agent of builder: Add to agent asks nothing and adds the sign-in as it is, since what tester reaches through it is what builder reaches.
  it("asks what an Agent reaches, and asks a sub-agent nothing", async () => {
    await addSignInTo({ id: "builder", name: "builder" });
    expect(byTestId("asked-what-it-reaches")!.textContent).toBe("builder");
    expect(granted).not.toHaveBeenCalled();

    await addSignInTo({ id: "tester", name: "tester", subAgent: true });
    expect(byTestId("asked-what-it-reaches")).toBeNull();
    expect(granted).toHaveBeenCalledTimes(1);
    expect(granted).toHaveBeenCalledWith(SIGN_IN.id, true);
  });
});

describe("a Connection made in the catalog", () => {
  // TEST_SCENARIO: the owner makes a Connection from builder's catalog. builder has no parent, so it is added to builder and the catalog says so. The owner makes one from tester's catalog: tester is a sub-agent and builder does not hold a Connection made just now, so the catalog adds nothing to tester and says only that the Connection was created.
  it("is added to an Agent, and not to a sub-agent", async () => {
    await createIn({ id: "builder", name: "builder" });
    expect(granted).toHaveBeenCalledWith("conn-new", true);
    expect(toasts).toHaveBeenLastCalledWith({
      kind: "success",
      message: "Connection added to this agent.",
    });

    granted.mockClear();
    await createIn({ id: "tester", name: "tester", subAgent: true });
    expect(granted).not.toHaveBeenCalled();
    expect(toasts).toHaveBeenLastCalledWith({
      kind: "success",
      message: "Connection created.",
    });
  });
});
