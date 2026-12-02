// @vitest-environment happy-dom
// TEST_OVERVIEW: an Agent's row in the sidebar shows New session and the Agent actions menu, and no Agent settings wrench: the menu holds Agent settings with every other action the viewer may take. The owner sees Rename, the messengers the installation has, Add editors, Agent settings and Delete; an Agent Editor sees only what their permissions allow, and Leave in place of Delete. A row whose viewer may not start a session shows the menu alone.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentView } from "../../types.js";

const channels = vi.hoisted(() => ({
  value: {} as { slack?: boolean; telegram?: boolean },
}));
vi.mock("../../modules/agents/api/queries.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAgents: () => ({ data: { availableChannels: channels.value } }),
}));
vi.mock("../../modules/sandboxes/hooks/use-agent-management.js", () => ({
  useAgentManagement: () => ({
    deleting: false,
    leaving: false,
    remove: vi.fn(),
    leave: vi.fn(),
  }),
}));

const { TooltipProvider } = await import("../../components/ui/tooltip.js");
const { SidebarAgentActions } =
  await import("../../modules/agents/components/sidebar-agent-actions.js");

const OWNER = [
  "settings",
  "channels",
  "editors",
  "delete",
  "sessions",
] as const;

function agentWith(
  role: "owner" | "editor",
  permissions: readonly string[],
): AgentView {
  return {
    id: "a-1",
    name: "Alpha",
    avatar: null,
    access: { role, editors: [], permissions },
  } as unknown as AgentView;
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  channels.value = {};
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

function render(agent: AgentView, canStart = true) {
  act(() =>
    root.render(
      createElement(
        TooltipProvider,
        null,
        createElement(SidebarAgentActions, {
          agent,
          ...(canStart && { onNewSession: () => {} }),
        }),
      ),
    ),
  );
}

async function openMenu() {
  const trigger = container.querySelector<HTMLButtonElement>(
    '[data-testid="agent-actions-menu"]',
  )!;
  await act(async () => {
    trigger.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
    );
    await new Promise((r) => setTimeout(r, 0));
  });
}
const labels = () =>
  [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
    (el) => el.textContent?.trim(),
  );

describe("an agent row's actions", () => {
  // TEST_SCENARIO: the row shows New session and the Agent actions menu, and no Agent settings wrench.
  it("are New session and the menu", () => {
    render(agentWith("owner", OWNER));
    expect(container.querySelector('[aria-label="New session"]')).not.toBe(
      null,
    );
    expect(
      container.querySelector('[data-testid="agent-actions-menu"]'),
    ).not.toBe(null);
    expect(container.querySelector('[aria-label="Agent settings"]')).toBe(null);
  });

  // TEST_SCENARIO: a viewer who may not start a session gets the menu alone.
  it("leave out New session when the viewer may not start one", () => {
    render(agentWith("editor", []), false);
    expect(container.querySelector('[aria-label="New session"]')).toBe(null);
    expect(
      container.querySelector('[data-testid="agent-actions-menu"]'),
    ).not.toBe(null);
  });
});

describe("the Agent actions menu", () => {
  // TEST_SCENARIO: the owner, on an installation with Slack and Telegram, sees every item, with Delete last.
  it("lists every action for the owner", async () => {
    channels.value = { slack: true, telegram: true };
    render(agentWith("owner", OWNER));
    await openMenu();
    expect(labels()).toEqual([
      "Rename",
      "Add to Slack channel",
      "Add to Telegram chat",
      "Add editors",
      "Agent settings",
      "Delete",
    ]);
  });

  // TEST_SCENARIO: with no messenger on the installation, the menu offers none.
  it("offers no messenger the installation lacks", async () => {
    render(agentWith("owner", OWNER));
    await openMenu();
    expect(labels()).toEqual([
      "Rename",
      "Add editors",
      "Agent settings",
      "Delete",
    ]);
  });

  // TEST_SCENARIO: an Agent Editor who holds only settings sees Rename, Agent settings and Leave: no messengers, no Add editors, no Delete.
  it("shows an Agent Editor only what they may do, and Leave", async () => {
    channels.value = { slack: true };
    render(agentWith("editor", ["settings", "sessions"]));
    await openMenu();
    expect(labels()).toEqual(["Rename", "Agent settings", "Leave"]);
  });

  // TEST_SCENARIO: choosing Agent settings leaves the focus off the menu's button, so a key pressed in the settings that open does not open the menu again.
  it("keeps the focus off its button once Agent settings opens", async () => {
    render(agentWith("owner", OWNER));
    await openMenu();
    const item = [
      ...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((el) => el.textContent?.trim() === "Agent settings")!;
    await act(async () => {
      item.click();
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(document.body.querySelector('[role="menu"]')).toBe(null);
    expect(document.activeElement).not.toBe(
      container.querySelector('[data-testid="agent-actions-menu"]'),
    );
  });
});
