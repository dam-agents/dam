// @vitest-environment happy-dom
// TEST_OVERVIEW: the Disable confirmation and its toast say where the disabled Agent goes for the person who disabled it: the owner finds it under Disabled on Home, and an Agent Editor, whose Home lists only their own Agents, keeps it under Shared with me in the sidebar.
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentView } from "../../types.js";

const fake = vi.hoisted(() => ({
  confirmed: [] as ReactNode[],
  toasts: [] as { message: string }[],
}));

vi.mock("../../store.js", () => {
  const state = {
    showConfirm: (content: ReactNode) => {
      fake.confirmed.push(content);
      return Promise.resolve(true);
    },
  };
  return {
    useStore: Object.assign(
      (select: (s: unknown) => unknown) => select(state),
      { getState: () => state },
    ),
  };
});
vi.mock("../../lib/toast.js", () => ({
  emitToast: (toast: { message: string }) => fake.toasts.push(toast),
}));
vi.mock("../../modules/agents/api/mutations.js", () => ({
  useDeleteAgent: () => ({ isPending: false }),
  useLeaveAgent: () => ({ isPending: false }),
  useSetAgentDisabled: () => ({
    isPending: false,
    mutateAsync: () => Promise.resolve(),
    mutate: () => {},
  }),
}));
vi.mock("../../modules/agents/hooks/use-confirm-delete-agent.js", () => ({
  useConfirmDeleteAgent: () => () => Promise.resolve(false),
}));
vi.mock("../../modules/agents/hooks/use-restart-agent.js", () => ({
  useRestartAgent: () => ({ restart: () => {} }),
}));

const { useAgentManagement } =
  await import("../../modules/sandboxes/hooks/use-agent-management.js");

function agentOf(role: "owner" | "editor"): AgentView {
  return {
    id: "a-1",
    name: "Archivist",
    access: {
      role,
      editors: [],
      ...(role === "editor" && { scopes: ["lifecycle:manage"] }),
    },
  } as unknown as AgentView;
}

let management: ReturnType<typeof useAgentManagement>;
function Probe() {
  management = useAgentManagement();
  return null;
}

let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fake.confirmed = [];
  fake.toasts = [];
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(createElement(Probe)));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

async function disable(role: "owner" | "editor") {
  await act(() => management.disable(agentOf(role)));
  const shown = document.createElement("div");
  const dialogRoot = createRoot(shown);
  act(() => dialogRoot.render(createElement("div", null, fake.confirmed[0])));
  const dialog = shown.textContent ?? "";
  act(() => dialogRoot.unmount());
  return { dialog, toast: fake.toasts[0]?.message };
}

describe("where a disabled Agent goes", () => {
  // TEST_SCENARIO: the owner is told it moves to Disabled on Home, in the dialog and in the toast.
  it("sends the owner to Disabled on Home", async () => {
    const { dialog, toast } = await disable("owner");
    expect(dialog).toContain("it moves to Disabled on Home.");
    expect(toast).toBe(
      "Archivist is disabled. Find it under Disabled on Home.",
    );
  });

  // TEST_SCENARIO: an Agent Editor is told it stays under Shared with me in the sidebar, and never sent to Home, where it is not listed for them.
  it("keeps an editor's Agent under Shared with me", async () => {
    const { dialog, toast } = await disable("editor");
    expect(dialog).toContain("it stays under Shared with me in the sidebar.");
    expect(dialog).not.toContain("Home");
    expect(toast).toBe(
      "Archivist is disabled. It stays under Shared with me in the sidebar.",
    );
  });
});
