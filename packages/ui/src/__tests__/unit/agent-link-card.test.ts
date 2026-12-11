// @vitest-environment happy-dom
// TEST_OVERVIEW: the chat turns a reply's `platform://agent` link into the Agent Card: the Agent's avatar, name and state from the Agents the viewer lists, and "Sub-agent" only when the Agent's stored parent is the Agent of this chat. A click opens that Agent's chat, on the linked session when the link names one. An Agent the viewer does not list, a bad id and a bad link show the link's own text, and never a link that navigates.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentView } from "../../types.js";

const CHAT = "agent-00000000000000c1";
const CHILD = "agent-00000000000000c2";
const OTHER = "agent-00000000000000c3";
const UNLISTED = "agent-00000000000000c4";

const fake = vi.hoisted(() => ({
  agents: [] as unknown[],
  selected: [] as string[],
  opened: [] as [string, string][],
}));

vi.mock("../../store.js", () => {
  const state = {
    selectedAgent: "agent-00000000000000c1",
    restartingAgents: new Map(),
    selectAgent: (id: string) => fake.selected.push(id),
  };
  return {
    useStore: Object.assign(
      (select: (s: unknown) => unknown) => select(state),
      { getState: () => state },
    ),
  };
});
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgent: (id: string | null) =>
    (fake.agents as AgentView[]).find((a) => a.id === id) ?? null,
}));
vi.mock("../../modules/agents/hooks/use-slow-start.js", () => ({
  useSlowStartIds: () => new Set(),
}));
vi.mock("../../modules/sessions/hooks/use-open-session.js", () => ({
  useOpenSession: () => (agentId: string, sessionId: string) =>
    fake.opened.push([agentId, sessionId]),
}));

const { Markdown } = await import("../../components/markdown.js");

function agent(id: string, name: string, parentId: string | null): AgentView {
  return {
    id,
    name,
    avatar: null,
    parentId,
    state: "running",
    disabled: false,
    overBudget: false,
  } as unknown as AgentView;
}

let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fake.agents = [
    agent(CHAT, "Lead", null),
    agent(CHILD, "Builder", CHAT),
    agent(OTHER, "Tester", "agent-00000000000000ff"),
  ];
  fake.selected = [];
  fake.opened = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

function show(markdown: string) {
  act(() => root.render(createElement(Markdown, null, markdown)));
  const card = container.querySelector<HTMLElement>(
    '[data-testid="agent-link-card"]',
  );
  return { card, text: container.textContent ?? "" };
}

describe("the Agent Card", () => {
  // TEST_SCENARIO: a sub-agent of this chat's Agent is shown by its listed name and state, labelled "Sub-agent", whatever name the link itself carries.
  it("shows a listed sub-agent with its name, state and label", () => {
    const { card } = show(
      `Started: [old name](platform://agent?id=${CHILD}&session=sess-1)`,
    );
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("Builder");
    expect(card?.textContent).not.toContain("old name");
    expect(card?.textContent).toContain("Sub-agent");
    expect(
      card?.querySelector('[data-testid="agent-link-state"]')?.textContent,
    ).toBe("Running");
    expect(card?.querySelector('[data-testid="agent-avatar"]')).not.toBeNull();
    expect(container.querySelector("a")).toBeNull();
  });

  // TEST_SCENARIO: an Agent the viewer lists whose stored parent is another Agent, and the chat's own Agent, get a card with no "Sub-agent" label: the label says whose sub-agent it is, not that it has a parent.
  it("labels no Agent whose parent is not this chat's Agent", () => {
    const other = show(`[Tester](platform://agent?id=${OTHER})`);
    expect(other.card?.textContent).toContain("Tester");
    expect(other.card?.textContent).not.toContain("Sub-agent");

    const self = show(`[Lead](platform://agent?id=${CHAT})`);
    expect(self.card?.textContent).toContain("Lead");
    expect(self.card?.textContent).not.toContain("Sub-agent");
  });

  // TEST_SCENARIO: a click on a card with a session opens that Agent's chat on that session; a card with no session opens the Agent's chat.
  it("opens the Agent's chat, on the linked session when there is one", () => {
    show(`[Builder](platform://agent?id=${CHILD}&session=sess-1)`);
    act(() => container.querySelector("button")?.click());
    expect(fake.opened).toEqual([[CHILD, "sess-1"]]);
    expect(fake.selected).toEqual([]);

    show(`[Builder](platform://agent?id=${CHILD})`);
    act(() => container.querySelector("button")?.click());
    expect(fake.selected).toEqual([CHILD]);
    expect(fake.opened).toEqual([[CHILD, "sess-1"]]);
  });

  // TEST_SCENARIO: an Agent the viewer does not list, an id that is no Agent's, and a link of another shape show the link's text alone: no card, no button, no anchor that navigates.
  it("shows plain text for an unlisted Agent, a bad id and a bad link", () => {
    for (const markdown of [
      `[Hidden](platform://agent?id=${UNLISTED})`,
      "[Hidden](platform://agent?id=Builder)",
      `[Hidden](platform://agent?id=${CHILD}&url=https://example.com)`,
      `[Hidden](platform://agents?id=${CHILD})`,
    ]) {
      const { card, text } = show(markdown);
      expect(card, markdown).toBeNull();
      expect(text, markdown).toBe("Hidden");
      expect(container.querySelector("a"), markdown).toBeNull();
      expect(container.querySelector("button"), markdown).toBeNull();
    }
  });
});
