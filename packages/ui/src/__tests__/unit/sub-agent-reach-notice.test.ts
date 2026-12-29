// @vitest-environment happy-dom
// TEST_OVERVIEW: a parent can use everything its sub-agents reach, and so can anyone who can steer the parent; the web app says so on both sides. A sub-agent's General page, Connections section and Network section say its parent can use all it reaches. A parent's same three places name its sub-agents, an Environment among them, each a link, and no Agent of another parent. An Agent with neither a parent nor sub-agents shows no such notice. A sub-agent's Connections section also says, above that, that it holds each connection as its parent holds it.
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentView } from "../../types.js";

const state = vi.hoisted(() => ({ agents: [] as unknown[] }));

vi.mock("../../brand.js", () => ({ getBrand: () => ({ name: "DAM" }) }));
vi.mock("../../auth.js", () => ({
  getUser: () => ({ profile: { sub: "alice" } }),
}));
vi.mock("../../store.js", () => ({
  useStore: (select: (s: Record<string, unknown>) => unknown) =>
    select({ showConfirm: vi.fn(), openAgentSettings: vi.fn() }),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgents: () => ({ data: { list: state.agents, shared: [] } }),
  useAgent: (id: string) =>
    (state.agents as AgentView[]).find((a) => a.id === id) ?? null,
}));
vi.mock("../../modules/sandboxes/hooks/use-agent-connection-grants.js", () => ({
  useAgentConnectionGrants: () => ({
    granted: [],
    grantedIds: new Set(),
    grants: new Map(),
    managesConnections: true,
    editors: [],
    audience: {},
    sharing: {},
    toggleGrant: vi.fn(),
    revokeGrants: vi.fn(),
  }),
}));
vi.mock("../../modules/connections/api/mutations.js", () => ({
  useSetPreferredConnection: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("../../modules/connections/api/queries.js", () => ({
  useAgentPageConnections: () => ({ data: [] }),
  useRestrictedOffer: () => null,
}));
vi.mock("../../modules/connections/hooks/use-catalog-groups.js", () => ({
  useCatalogGroups: () => ({ populated: [], templateById: new Map() }),
}));
vi.mock("../../modules/connections/hooks/use-grant-row-scope.js", () => ({
  catalogRowScope: () => undefined,
  useGrantRowScope: () => undefined,
}));
vi.mock("../../modules/connections/hooks/use-grant-scope-agent.js", () => ({
  useGrantScopeAgent: () => undefined,
}));
vi.mock("../../modules/satellites/hooks/use-agent-satellites.js", () => ({
  useAgentSatellites: () => ({ granted: [], grantControls: () => ({}) }),
}));
vi.mock(
  "../../modules/sandboxes/components/granted-connections-panel.js",
  () => ({
    GrantedConnectionsPanel: () => createElement("p", null, "SECTION-BODY"),
  }),
);
vi.mock(
  "../../modules/connections/components/connection-catalog-modal.js",
  () => ({ ConnectionCatalogModal: () => null }),
);
vi.mock("../../modules/egress-rules/api/queries.js", () => ({
  useEgressRulesForAgent: () => ({
    data: [],
    isLoading: false,
    isError: false,
  }),
  useCurrentPreset: () => ({ data: "none" }),
  useInsideHosts: () => ({ data: [] }),
  usePlatformRule: () => ({ data: { state: "active", host: "<host>" } }),
}));
vi.mock("../../modules/egress-rules/api/mutations.js", () => ({
  useApplyEgressPreset: () => ({ mutate: vi.fn(), isPending: false }),
  useCreateEgressRule: () => ({ mutate: vi.fn(), isPending: false }),
  useRevokeEgressRule: () => ({ mutate: vi.fn(), isPending: false }),
  useRestorePlatformRule: () => ({ mutate: vi.fn(), isPending: false }),
}));

const { SubAgentParentNotice, SubAgentReachNotice } =
  await import("../../modules/agents/components/sub-agent-parent-notice.js");
const { ConnectionsSection } =
  await import("../../modules/sandboxes/components/connections-section.js");
const { AgentEgressEditor } =
  await import("../../modules/egress-rules/components/agent-egress-editor.js");
const { TooltipProvider } = await import("../../components/ui/tooltip.js");

const SUB_AGENT_SIDE =
  "Its parent can use everything this agent can reach, its connections and network rules included, and so can anyone who can steer its parent.";

const agent = (
  id: string,
  parentId: string | null = null,
  environmentOf: string | null = null,
) =>
  ({
    id,
    name: id,
    parentId,
    environmentOf,
    access: { role: "owner", editors: [], permissions: [] },
  }) as unknown as AgentView;

/* UNIT_BOUNDARY_DESCRIPTION: the page an element renders, as the browser parses it. */
const page = (element: ReactElement) => {
  const holder = document.createElement("div");
  holder.innerHTML = renderToStaticMarkup(
    createElement(TooltipProvider, null, element),
  );
  return holder;
};

const reach = (holder: HTMLElement) =>
  holder.querySelector('[data-testid="sub-agent-reach-notice"]')?.textContent ??
  null;

const general = (id: string) =>
  page(
    createElement(SubAgentParentNotice, {
      agent: (state.agents as AgentView[]).find((a) => a.id === id)!,
    }),
  );

const header = () => createElement("h1", null, "SECTION-HEADER");

const sections = {
  connections: (agentId: string) =>
    page(
      createElement(ConnectionsSection, {
        agentId,
        header,
        oauthReturnView: "/",
      }),
    ),
  network: (agentId: string) =>
    page(createElement(AgentEgressEditor, { agentId, header })),
};

beforeEach(() => {
  state.agents = [
    agent("builder"),
    agent("tester", "builder"),
    agent("preview", "builder"),
    agent("scratch"),
    agent("helper", "scratch", "scratch"),
    agent("lonely"),
  ];
});

describe("a sub-agent's notice", () => {
  // TEST_SCENARIO: tester's General page ends its parent notice with what builder, and whoever steers builder, can use through it.
  it("says on its General page that its parent can use all it reaches", () => {
    const shown = general("tester").textContent;
    expect(shown).toBe(
      `This agent is a sub-agent of builder. Its parent can run work in it, enter its terminal, give it connections the parent holds, copy the parent's network hosts to it, and delete it. It is deleted when its parent is deleted. ${SUB_AGENT_SIDE}`,
    );
  });

  // TEST_SCENARIO: a sub-agent whose parent the viewer does not list still says it, naming no one.
  it("says it when the viewer does not list the parent", () => {
    state.agents = [agent("tester", "builder")];
    expect(
      page(
        createElement(SubAgentReachNotice, {
          agentId: "tester",
          section: "connections",
        }),
      ).textContent,
    ).toBe(SUB_AGENT_SIDE);
  });

  // TEST_SCENARIO: lonely has no parent and no sub-agents: its General page shows nothing.
  it("is absent on a top-level Agent with no sub-agents", () => {
    expect(general("lonely").textContent).toBe("");
  });
});

describe("a parent's notice", () => {
  // TEST_SCENARIO: builder's General page names tester and preview, each a link, and not helper, which is scratch's.
  it("names its own sub-agents, each a link, and no other parent's", () => {
    const holder = general("builder");
    expect(reach(holder)).toBe(
      "This agent can use everything its sub-agents can reach, their connections and network rules included: tester and preview. So can anyone who can steer this agent.",
    );
    expect(
      [...holder.querySelectorAll("button")].map((b) => b.textContent),
    ).toEqual(["tester", "preview"]);
    expect(reach(holder)).not.toContain("helper");
  });

  // TEST_SCENARIO: an Environment is an Agent row with a parent, so scratch's Environment helper is named like any sub-agent.
  it("names an Environment like any sub-agent", () => {
    expect(reach(general("scratch"))).toContain(": helper. ");
  });

  // TEST_SCENARIO: lonely has no sub-agents, so no parent notice shows.
  it("is absent when the Agent has no sub-agents", () => {
    expect(reach(general("lonely"))).toBeNull();
  });
});

describe("the connections section of a sub-agent", () => {
  // TEST_SCENARIO: tester's Connections section says, before the list, that tester holds each connection as builder holds it and where to change one, with builder as a link; lonely's says no such thing.
  it("says it holds each connection as its parent holds it", () => {
    const notice = sections
      .connections("tester")
      .querySelector('[data-testid="sub-agent-copy-notice"]')!;
    expect(notice.textContent).toMatch(
      /^This agent is a sub-agent of builder\. It holds each connection as its parent holds it\. /,
    );
    expect(notice.querySelector("button")!.textContent).toBe("builder");
    expect(
      sections
        .connections("lonely")
        .querySelector('[data-testid="sub-agent-copy-notice"]'),
    ).toBeNull();
  });
});

describe.each(["connections", "network"] as const)(
  "the %s section",
  (section) => {
    const render = sections[section];

    // TEST_SCENARIO: tester's section shows the sub-agent side under the section's header, before the section's own content.
    it("shows the sub-agent side under its header", () => {
      const holder = render("tester");
      expect(reach(holder)).toBe(SUB_AGENT_SIDE);
      const notice = holder.querySelector(
        '[data-testid="sub-agent-reach-notice"]',
      )!;
      const heading = holder.querySelector("h1")!;
      expect(
        heading.compareDocumentPosition(notice) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    // TEST_SCENARIO: builder's section names tester and preview; lonely's shows no such notice.
    it("shows the parent side, and nothing on an Agent with neither", () => {
      expect(reach(render("builder"))).toMatch(/: tester and preview\. /);
      expect(reach(render("lonely"))).toBeNull();
    });
  },
);
