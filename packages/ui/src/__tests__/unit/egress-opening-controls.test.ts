// @vitest-environment happy-dom
// TEST_OVERVIEW: which controls of an agent's Network access open its network, and when they are shown: only once the agent is loaded and the viewer holds the permission that opens it, so a restricted agent never shows them, not even while its record loads.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "../../components/ui/tooltip.js";
import type { AgentView } from "../../types.js";

const state = vi.hoisted(() => ({
  agent: null as AgentView | null,
}));

vi.mock("../../modules/egress-rules/api/queries.js", () => ({
  useEgressRulesForAgent: () => ({
    data: [],
    isLoading: false,
    isError: false,
  }),
  useCurrentPreset: () => ({ data: "none" }),
  usePlatformRule: () => ({ data: { state: "unavailable" } }),
  useInsideHosts: () => ({ data: ["status.corp.example"] }),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgent: () => state.agent,
}));
vi.mock("../../modules/egress-rules/api/mutations.js", () => ({
  useApplyEgressPreset: () => ({ mutate: vi.fn(), isPending: false }),
  useCreateEgressRule: () => ({ mutate: vi.fn(), isPending: false }),
  useRevokeEgressRule: () => ({ mutate: vi.fn(), isPending: false }),
  useRestorePlatformRule: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("../../modules/connections/api/queries.js", () => ({
  useAgentPageConnections: () => ({ data: [] }),
}));
vi.mock("../../modules/agents/hooks/use-sub-agents.js", () => ({
  useSubAgents: () => [],
  useParentAgent: () => null,
  useIsSubAgent: () => false,
}));
vi.mock("../../auth.js", () => ({
  getUser: () => ({ profile: { sub: "ada" } }),
}));
vi.mock("../../store.js", () => ({
  useStore: (select: (s: Record<string, unknown>) => unknown) =>
    select({ showConfirm: vi.fn() }),
}));

const { AgentEgressEditor } =
  await import("../../modules/egress-rules/components/agent-egress-editor.js");

const agent = (restricted: boolean, permissions: string[]) =>
  ({
    id: "vault",
    name: "vault",
    restricted,
    access: { role: "owner", editors: [], permissions },
  }) as unknown as AgentView;

let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() =>
    root!.render(
      createElement(
        TooltipProvider,
        null,
        createElement(AgentEgressEditor, {
          agentId: "vault",
          header: () => null,
        }),
      ),
    ),
  );
  return {
    preset: container.querySelector('[data-testid="egress-preset-open"]'),
    inside: container.querySelector('[data-testid="egress-inside-hosts"]'),
  };
}

describe("the controls that open an agent's network", () => {
  // TEST_SCENARIO: an owner who holds the opening permission on an ordinary agent is offered the preset.
  it("shows the preset to a viewer who holds the opening permission", () => {
    state.agent = agent(false, [
      "egressRules:manage",
      "egressAllowances:manage",
    ]);
    expect(mount().preset).not.toBeNull();
  });

  // TEST_SCENARIO: nobody holds the opening permission on a restricted agent, so its owner is shown the inside hosts and no preset.
  it("shows a restricted agent's owner the inside hosts and no preset", () => {
    state.agent = agent(true, ["egressRules:manage"]);
    const shown = mount();
    expect(shown.preset).toBeNull();
    expect(shown.inside?.textContent).toContain("status.corp.example");
  });

  // TEST_SCENARIO: while the agent's record loads, the page cannot know whether it is restricted, so it offers nothing that opens the network.
  it("shows no preset while the agent is not loaded", () => {
    state.agent = null;
    expect(mount().preset).toBeNull();
  });
});
