// @vitest-environment happy-dom
// TEST_OVERVIEW: revoking a deny rule on the agent's Network access page widens what the agent reaches, so it asks first, in a destructive dialog naming the host. On a sub-agent the dialog adds that its parent can use that too; on an Agent with sub-agents, that their own rules stay. Cancel revokes nothing. A revoke that also restarts network access asks once, with both texts in one dialog. Revoking an allow rule asks only when it restarts network access, as before.
import type { EgressRuleView } from "api-server-api";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "../../components/ui/tooltip.js";
import type { AgentView } from "../../types.js";

const state = vi.hoisted(() => ({
  rules: [] as EgressRuleView[],
  agents: [] as unknown[],
  answer: true,
  confirm: vi.fn(),
  revoked: [] as unknown[],
}));

vi.mock("../../modules/egress-rules/api/queries.js", () => ({
  useEgressRulesForAgent: () => ({
    data: state.rules,
    isLoading: false,
    isError: false,
  }),
  fetchEgressRulesForAgent: async () => state.rules,
  useCurrentPreset: () => ({ data: "none" }),
  usePlatformRule: () => ({ data: { state: "unavailable" } }),
  useInsideHosts: () => ({ data: [] }),
}));
vi.mock("../../modules/egress-rules/api/mutations.js", () => ({
  useApplyEgressPreset: () => ({ mutate: vi.fn(), isPending: false }),
  useCreateEgressRule: () => ({ mutate: vi.fn(), isPending: false }),
  useRevokeEgressRule: () => ({
    mutate: (input: unknown) => state.revoked.push(input),
    isPending: false,
  }),
  useRestorePlatformRule: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("../../modules/connections/api/queries.js", () => ({
  useAgentPageConnections: () => ({ data: [] }),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgents: () => ({ data: { list: state.agents, shared: [] } }),
  useAgent: () => null,
}));
vi.mock("../../brand.js", () => ({ getBrand: () => ({ name: "DAM" }) }));
vi.mock("../../auth.js", () => ({
  getUser: () => ({ profile: { sub: "alice" } }),
}));
vi.mock("../../store.js", () => ({
  useStore: (select: (s: Record<string, unknown>) => unknown) =>
    select({ showConfirm: state.confirm, openAgentSettings: vi.fn() }),
}));

const { AgentEgressEditor } =
  await import("../../modules/egress-rules/components/agent-egress-editor.js");

const rule = (
  id: string,
  verdict: "allow" | "deny",
  host: string,
  pathPattern = "*",
) =>
  ({
    id,
    agentId: "builder",
    host,
    method: "*",
    pathPattern,
    verdict,
    source: "manual",
    decidedBy: "alice",
  }) as unknown as EgressRuleView;

const agent = (id: string, parentId: string | null = null) =>
  ({ id, name: id, parentId }) as unknown as AgentView;

let root: ReturnType<typeof createRoot> | null = null;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.agents = [agent("builder"), agent("tester", "builder"), agent("lone")];
  state.rules = [
    rule("deny-1", "deny", "evil.example.com"),
    rule("allow-1", "allow", "api.example.com"),
    rule("deny-path", "deny", "uploads.example.com", "/v1/*"),
    rule("allow-path", "allow", "docs.example.com", "/v1/*"),
  ];
  state.answer = true;
  state.revoked = [];
  state.confirm.mockReset();
  state.confirm.mockImplementation(async () => state.answer);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

/* UNIT_BOUNDARY_DESCRIPTION: the page of one Agent, with the Revoke of the rule for a host clicked and every dialog it asked answered. */
async function revoke(agentId: string, host: string) {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() =>
    root!.render(
      createElement(
        TooltipProvider,
        null,
        createElement(AgentEgressEditor, { agentId, header: () => null }),
      ),
    ),
  );
  const button = container.querySelector<HTMLButtonElement>(
    `button[aria-label="Revoke rule for ${host}"]`,
  )!;
  await act(async () => button.click());
}

const asked = () =>
  state.confirm.mock.calls.map(([message, title, options]) => ({
    message,
    title,
    options,
  }));

describe("revoking a deny rule", () => {
  // TEST_SCENARIO: on lone, an Agent with neither a parent nor sub-agents, the dialog is destructive, names the host, and adds no sentence; Cancel keeps the rule.
  it("asks first, and Cancel revokes nothing", async () => {
    state.answer = false;
    await revoke("lone", "evil.example.com");
    expect(asked()).toEqual([
      {
        message:
          "This agent can then reach evil.example.com wherever another rule or your approval allows it.",
        title: "Revoke a deny rule?",
        options: { kind: "destructive", confirmLabel: "Revoke rule" },
      },
    ]);
    expect(state.revoked).toEqual([]);
  });

  // TEST_SCENARIO: confirming the dialog revokes that one rule.
  it("revokes the rule once confirmed", async () => {
    await revoke("lone", "evil.example.com");
    expect(state.confirm).toHaveBeenCalledTimes(1);
    expect(state.revoked).toEqual([{ id: "deny-1" }]);
  });

  // TEST_SCENARIO: on tester, a sub-agent, the dialog adds that its parent can use that too.
  it("says on a sub-agent that its parent can use that too", async () => {
    await revoke("tester", "evil.example.com");
    expect(asked()[0]?.message).toBe(
      "This agent can then reach evil.example.com wherever another rule or your approval allows it. Its parent can use that too.",
    );
  });

  // TEST_SCENARIO: on builder, which has a sub-agent, the dialog adds that the sub-agents keep their own rules.
  it("says on a parent that its sub-agents keep their own rules", async () => {
    await revoke("builder", "evil.example.com");
    expect(asked()[0]?.message).toBe(
      "This agent can then reach evil.example.com wherever another rule or your approval allows it. Its sub-agents keep their own rules; this does not change them.",
    );
  });

  // TEST_SCENARIO: a path-scoped deny rule needs request inspection, so revoking it also restarts network access: one destructive dialog carries both texts, with the restart's button label, and one answer revokes it.
  it("asks once when it also restarts network access", async () => {
    await revoke("lone", "uploads.example.com");
    expect(state.confirm).toHaveBeenCalledTimes(1);
    const [{ message, title, options }] = asked();
    expect(title).toBe("Revoke a deny rule?");
    expect(options).toEqual({
      kind: "destructive",
      confirmLabel: "Revoke and restart",
    });
    expect(message).toMatch(
      /^This agent can then reach uploads\.example\.com wherever another rule or your approval allows it\. Network access restarts \(~5–15s\) to stop inspecting requests to uploads\.example\.com\. /,
    );
    expect(state.revoked).toEqual([{ id: "deny-path" }]);
  });
});

describe("revoking an allow rule", () => {
  // TEST_SCENARIO: an allow rule that needs no restart is revoked at once, with no dialog, on a parent too.
  it("asks nothing when it does not restart network access", async () => {
    await revoke("builder", "api.example.com");
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.revoked).toEqual([{ id: "allow-1" }]);
  });

  // TEST_SCENARIO: an allow rule that restarts network access asks only the restart question, as before.
  it("asks only the restart question when it restarts", async () => {
    await revoke("tester", "docs.example.com");
    const [{ title, options }] = asked();
    expect(state.confirm).toHaveBeenCalledTimes(1);
    expect(title).toBe("Restart network access?");
    expect(options).toEqual({ confirmLabel: "Revoke and restart" });
    expect(state.revoked).toEqual([{ id: "allow-path" }]);
  });
});
