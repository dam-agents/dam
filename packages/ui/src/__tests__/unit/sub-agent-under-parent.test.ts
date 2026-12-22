// @vitest-environment happy-dom
// TEST_OVERVIEW: a sub-agent is an ordinary Agent shown under its parent. The sidebar lists it one level in under its parent, and only an Agent with sub-agents has rows under it; a sub-agent whose parent the viewer does not list stands at the top level. An agent view lists the open Agent's family: its parent when it is a sub-agent, else the Agent, then that one's sub-agents. A sub-agent's General page names its parent, with a link, says what the parent may do with it and that it is deleted with its parent. Deleting an Agent names the sub-agents that go with it, in the confirmation and on the Delete action.
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentView } from "../../types.js";

const state = vi.hoisted(() => ({
  agents: [] as unknown[],
  confirm: vi.fn(async (..._args: unknown[]) => true),
}));

vi.mock("../../store.js", () => ({
  useStore: (select: (s: Record<string, unknown>) => unknown) =>
    select({ showConfirm: state.confirm, openAgentSettings: vi.fn() }),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgents: () => ({ data: { list: state.agents, shared: [] } }),
}));

const { familyOf, nestSubAgents, deleteDescription } =
  await import("../../modules/agents/lib/sub-agents.js");
const { SubAgentParentNotice } =
  await import("../../modules/agents/components/sub-agent-parent-notice.js");
const { useConfirmDeleteAgent } =
  await import("../../modules/agents/hooks/use-confirm-delete-agent.js");

const agent = (id: string, parentId: string | null = null) =>
  ({ id, name: id, parentId }) as unknown as AgentView;

/* UNIT_BOUNDARY_DESCRIPTION: the words an element shows, as the browser reads them from its markup. */
const text = (element: ReactElement) => {
  const holder = document.createElement("div");
  holder.innerHTML = renderToStaticMarkup(element);
  return holder.textContent ?? "";
};

const shape = (agents: AgentView[]) =>
  nestSubAgents(agents).map(({ agent, subAgents }) => [
    agent.id,
    subAgents.map((sub) => sub.id),
  ]);

beforeEach(() => {
  state.agents = [
    agent("builder"),
    agent("tester", "builder"),
    agent("scratch"),
  ];
  state.confirm.mockClear();
});

describe("the sidebar's list of Agents", () => {
  // TEST_SCENARIO: builder holds tester and checker; they sit under builder in the list's order, and builder keeps its place among the Agents of the account.
  it("puts a sub-agent under its parent, in the list's order", () => {
    expect(
      shape([
        agent("checker", "builder"),
        agent("scratch"),
        agent("builder"),
        agent("tester", "builder"),
      ]),
    ).toEqual([
      ["scratch", []],
      ["builder", ["checker", "tester"]],
    ]);
  });

  // TEST_SCENARIO: no Agent has a sub-agent; the list is the same list, with nothing under any Agent.
  it("nests nothing when no Agent has a sub-agent", () => {
    expect(shape([agent("builder"), agent("scratch")])).toEqual([
      ["builder", []],
      ["scratch", []],
    ]);
  });

  // TEST_SCENARIO: the viewer lists tester but not its parent, since the parent is disabled or not theirs; tester stands at the top level rather than vanishing.
  it("shows a sub-agent at the top level when its parent is not listed", () => {
    expect(shape([agent("tester", "builder"), agent("scratch")])).toEqual([
      ["tester", []],
      ["scratch", []],
    ]);
  });

  // TEST_SCENARIO: a stored row that would nest two levels deep shows one level at most: an Agent under a sub-agent stands at the top level.
  it("nests one level deep at most", () => {
    expect(
      shape([
        agent("builder"),
        agent("tester", "builder"),
        agent("deep", "tester"),
      ]),
    ).toEqual([
      ["builder", ["tester"]],
      ["deep", []],
    ]);
  });
});

describe("a sub-agent's General page", () => {
  // TEST_SCENARIO: tester's page names builder, says what builder may do with it and that it goes with builder; it never says it expires.
  it("names its parent and what the parent may do with it", () => {
    const shown = text(
      createElement(SubAgentParentNotice, {
        agent: agent("tester", "builder"),
      }),
    );
    expect(shown).toBe(
      "This agent is a sub-agent of builder. Its parent can run work in it, enter its terminal, give it connections the parent holds, copy the parent's network hosts to it, and delete it. It is deleted when its parent is deleted. Its parent can use everything this agent can reach, its connections and network rules included, and so can anyone who can steer its parent.",
    );
    expect(shown).not.toMatch(/expire/i);
  });

  // TEST_SCENARIO: the parent's name is a link, so the viewer opens the parent from the sub-agent's page.
  it("links to the parent", () => {
    const markup = renderToStaticMarkup(
      createElement(SubAgentParentNotice, {
        agent: agent("tester", "builder"),
      }),
    );
    expect(markup).toMatch(/<button[^>]*>builder<\/button>/);
  });

  // TEST_SCENARIO: a viewer who does not list the parent reads "another agent", and no id.
  it("names a parent the viewer does not list as another agent", () => {
    state.agents = [agent("tester", "builder")];
    expect(
      text(
        createElement(SubAgentParentNotice, {
          agent: agent("tester", "builder"),
        }),
      ),
    ).toMatch(/^This agent is a sub-agent of another agent\. /);
  });

  // TEST_SCENARIO: an Agent with no parent and no sub-agents shows nothing.
  it("shows nothing on an Agent with no parent", () => {
    expect(
      text(createElement(SubAgentParentNotice, { agent: agent("scratch") })),
    ).toBe("");
  });
});

describe("an agent view's family", () => {
  const family = (open: string, agents: AgentView[]) =>
    familyOf(open, agents).map(({ id }) => id);
  const listed = [
    agent("builder"),
    agent("tester", "builder"),
    agent("scratch"),
    agent("checker", "builder"),
  ];

  // TEST_SCENARIO: the user opens builder; the view lists builder and both its sub-agents, in the list's order, and leaves scratch out.
  it("lists an open Agent with its sub-agents", () => {
    expect(family("builder", listed)).toEqual(["builder", "tester", "checker"]);
  });

  // TEST_SCENARIO: the user opens tester, a sub-agent; the view still lists its parent builder and its sibling checker, so the user keeps their place.
  it("lists an open sub-agent's parent and siblings", () => {
    expect(family("tester", listed)).toEqual(["builder", "tester", "checker"]);
  });

  // TEST_SCENARIO: the open Agent has no sub-agent; the view lists it alone, as before.
  it("lists an Agent with no sub-agent alone", () => {
    expect(family("scratch", listed)).toEqual(["scratch"]);
  });

  // TEST_SCENARIO: the viewer lists tester but not its parent; the view lists tester alone rather than a parent the viewer cannot see.
  it("lists a sub-agent alone when its parent is not listed", () => {
    expect(family("tester", [agent("tester", "builder")])).toEqual(["tester"]);
  });

  // TEST_SCENARIO: the open Agent is not in the list, as for a Shared Agent in the own Agents section; the view lists nothing.
  it("lists nothing for an Agent the list leaves out", () => {
    expect(family("elsewhere", listed)).toEqual([]);
  });
});

describe("deleting an Agent", () => {
  const asked = (agentId: string) => {
    let confirm: ReturnType<typeof useConfirmDeleteAgent> | undefined;
    renderToStaticMarkup(
      createElement(() => {
        confirm = useConfirmDeleteAgent();
        return null;
      }),
    );
    void confirm!(agent(agentId));
    const calls = state.confirm.mock.calls;
    const [body] = calls[calls.length - 1] as [ReactElement];
    return text(body);
  };

  // TEST_SCENARIO: the confirmation for builder names tester, which goes with it; scratch's is the one it always was.
  it("names the sub-agents that go with it in the confirmation", () => {
    expect(asked("builder")).toBe(
      "This also deletes its workspace and sessions, and its sub-agent tester. There is no going back.",
    );
    state.agents = [
      agent("builder"),
      agent("tester", "builder"),
      agent("checker", "builder"),
    ];
    expect(asked("builder")).toBe(
      "This also deletes its workspace and sessions, and its sub-agents tester and checker. There is no going back.",
    );
    expect(asked("scratch")).toBe(
      "This also deletes its workspace and sessions. There is no going back.",
    );
  });

  // TEST_SCENARIO: the Delete action on the General page says the same.
  it("names them on the Delete action", () => {
    expect(deleteDescription([agent("tester"), agent("checker")])).toBe(
      "Delete the agent with its workspace, its sessions and its sub-agents tester and checker. There is no going back.",
    );
    expect(deleteDescription([])).toBe(
      "Delete the agent with its workspace and sessions. There is no going back.",
    );
  });
});
