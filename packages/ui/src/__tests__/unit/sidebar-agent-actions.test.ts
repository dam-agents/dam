// @vitest-environment happy-dom
// TEST_OVERVIEW: an Agent's row in the sidebar shows the Agent actions menu alone, with no New session icon (a click on the row starts one) and no Agent settings wrench: the menu holds Agent settings with every other action the viewer may take. The owner sees Rename, Add editors and the messengers the installation has, then Agent settings, Disable (Enable on a disabled Agent) and Delete; an Agent Editor sees only what their scopes allow, and Leave in place of Delete.
import type { AgentAccess } from "api-server-api";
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
const management = vi.hoisted(() => ({ disable: vi.fn(), enable: vi.fn() }));
vi.mock("../../modules/sandboxes/hooks/use-agent-management.js", () => ({
  useAgentManagement: () => ({
    deleting: false,
    leaving: false,
    togglingDisabled: false,
    remove: vi.fn(),
    leave: vi.fn(),
    disable: management.disable,
    enable: management.enable,
  }),
}));

const { TooltipProvider } = await import("../../components/ui/tooltip.js");
const { SidebarAgentActions } =
  await import("../../modules/agents/components/sidebar-agent-actions.js");

const OWNER: AgentAccess = { role: "owner", editors: [] };

function agentWith(access: AgentAccess, disabled = false): AgentView {
  return {
    id: "a-1",
    name: "Alpha",
    avatar: null,
    disabled,
    access,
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

function render(agent: AgentView) {
  act(() =>
    root.render(
      createElement(
        TooltipProvider,
        null,
        createElement(SidebarAgentActions, { agent }),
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
  // TEST_SCENARIO: the row shows the Agent actions menu alone: no New session icon, since a click on the row starts one, and no Agent settings wrench.
  it("are the menu alone", () => {
    render(agentWith(OWNER));
    expect(container.querySelector('[aria-label="New session"]')).toBe(null);
    expect(
      container.querySelector('[data-testid="agent-actions-menu"]'),
    ).not.toBe(null);
    expect(container.querySelector('[aria-label="Agent settings"]')).toBe(null);
  });
});

describe("the Agent actions menu", () => {
  // TEST_SCENARIO: the owner, on an installation with Slack and Telegram, sees every item, with Delete last.
  it("lists every action for the owner", async () => {
    channels.value = { slack: true, telegram: true };
    render(agentWith(OWNER));
    await openMenu();
    expect(labels()).toEqual([
      "Rename",
      "Add editors",
      "Add to Slack channel",
      "Add to Telegram chat",
      "Agent settings",
      "Disable",
      "Delete",
    ]);
  });

  // TEST_SCENARIO: with no messenger on the installation, the menu offers none.
  it("offers no messenger the installation lacks", async () => {
    render(agentWith(OWNER));
    await openMenu();
    expect(labels()).toEqual([
      "Rename",
      "Add editors",
      "Agent settings",
      "Disable",
      "Delete",
    ]);
  });

  // TEST_SCENARIO: on a disabled Agent the same item reads Enable and turns it back on with no confirmation; on an enabled one Disable goes through the confirming task.
  it("offers Enable on a disabled Agent and Disable on an enabled one", async () => {
    render(agentWith(OWNER, true));
    await openMenu();
    expect(labels()).toContain("Enable");
    expect(labels()).not.toContain("Disable");
    act(() =>
      [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((el) => el.textContent?.trim() === "Enable")!
        .click(),
    );
    expect(management.enable).toHaveBeenCalledTimes(1);
    expect(management.disable).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: an Agent Editor who holds only the settings and sessions scopes sees Rename, Agent settings and Leave: no messengers, no Add editors, no Delete.
  it("shows an Agent Editor only what they may do, and Leave", async () => {
    channels.value = { slack: true };
    render(
      agentWith({
        role: "editor",
        ownerEmail: null,
        editors: [],
        scopes: ["settings:manage", "sessions:manage"],
      }),
    );
    await openMenu();
    expect(labels()).toEqual(["Rename", "Agent settings", "Leave"]);
  });

  // TEST_SCENARIO: choosing Agent settings leaves the focus off the menu's button, so a key pressed in the settings that open does not open the menu again.
  it("keeps the focus off its button once Agent settings opens", async () => {
    render(agentWith(OWNER));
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
