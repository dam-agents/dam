// TEST_OVERVIEW: the Daily limit card of an agent's Usage section, for a sub-agent. A sub-agent has a limit of its own, so its card shows its spend, its own limit and the button that sets it, as any agent's card does. The spend status of a sub-agent also carries the limits of its parent, because they count its calls; the card shows none of them as the sub-agent's own, and a note names the parent instead.
import type { SpendLimitView, SpendStatus } from "api-server-api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "../../components/ui/tooltip.js";
import { AgentSpendLimitCard } from "../../modules/spend/components/agent-spend-limit-card.js";
import {
  AGENT_LIMIT_HELP,
  SUB_AGENT_LIMIT_HELP,
} from "../../modules/spend/lib/copy.js";
import {
  agentConnectionLevels,
  agentLevels,
} from "../../modules/spend/lib/limit-levels.js";

const BUILDER = "agent-builder";
const TESTER = "agent-tester";
const KEY = { id: "conn-key", name: "Anthropic", templateId: "anthropic" };
const DOLLAR = 1_000_000;

const state = vi.hoisted(() => ({
  agents: [] as {
    id: string;
    name: string;
    parentId: string | null;
    spawnedBy: string | null;
  }[],
  status: undefined as unknown,
}));

vi.mock("../../store.js", () => ({
  useStore: (select: (s: Record<string, unknown>) => unknown) =>
    select({
      openAgentSettings: vi.fn(),
      clearAgentSettingsFocus: vi.fn(),
      navigateToSettings: vi.fn(),
      agentSettings: null,
    }),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgents: () => ({
    data: { list: state.agents, shared: [] },
    isPending: false,
  }),
  useAgentDisplayName: (agentId: string) =>
    state.agents.find((agent) => agent.id === agentId)?.name ?? agentId,
  useAgent: () => undefined,
}));
vi.mock("../../modules/spend/api/mutations.js", () => ({
  useSetSpendLimit: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("../../modules/agents/components/avatar/agent-avatar.js", () => ({
  AgentAvatar: () => null,
}));
vi.mock("../../modules/providers/components/card-icon.js", () => ({
  CardIcon: () => null,
}));
vi.mock("../../modules/sessions/api/session-pair.js", () => ({
  useProviderConnections: () => ({
    granted: [{ id: "conn-key", name: "Anthropic", templateId: "anthropic" }],
    owned: [],
    loaded: true,
    failed: false,
  }),
}));
vi.mock("../../modules/spend/api/queries.js", () => ({
  useAgentSpendStatus: () => ({ data: state.status, isError: false }),
}));

function limit(
  scope: SpendLimitView["scope"],
  dollars: number,
  spent: number,
): SpendLimitView {
  return {
    id: JSON.stringify(scope),
    scope,
    unit: "usd",
    amountMicros: dollars * DOLLAR,
    extensions: 0,
    effectiveMicros: dollars * DOLLAR,
    spentMicros: spent * DOLLAR,
    leftMicros: (dollars - spent) * DOLLAR,
    state: "ok",
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the spend status the server returns for tester, a sub-agent of builder that has spent $1.50 today: its own limits when it has any, and always the limits of builder, which count its calls too. */
function statusOfTester(own: "with its own limits" | "with none"): SpendStatus {
  const spent = {
    unit: "usd" as const,
    costMicros: 1.5 * DOLLAR,
    estimatedCalls: 0,
    awaitingCalls: 0,
  };
  return {
    day: "2026-12-10",
    resetsAt: "2026-12-11T00:00:00.000Z",
    limits: [
      limit({ kind: "agent", agentId: BUILDER }, 10, 7),
      limit(
        { kind: "connection", agentId: BUILDER, connectionId: KEY.id },
        8,
        7,
      ),
      ...(own === "with its own limits"
        ? [
            limit({ kind: "agent", agentId: TESTER }, 2, 1.5),
            limit(
              { kind: "connection", agentId: TESTER, connectionId: KEY.id },
              3,
              1.5,
            ),
          ]
        : []),
    ],
    ceiling: null,
    spent: [spent],
    spentByConnection: [{ ...spent, connectionId: KEY.id }],
    ownerSpentByConnection: [],
    binding: [],
  };
}

const render = (agentId: string) =>
  renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(AgentSpendLimitCard, { agentId }),
    ),
  );

describe("the Daily limit card of a sub-agent", () => {
  /* UNIT_BOUNDARY_DESCRIPTION: the agents the user sees, as the server lists them: tester's stored parent is builder. The card reads the parent from this list. */
  beforeEach(() => {
    state.agents = [
      { id: BUILDER, name: "builder", parentId: null, spawnedBy: null },
      { id: TESTER, name: "tester", parentId: BUILDER, spawnedBy: null },
    ];
    state.status = statusOfTester("with its own limits");
  });

  // TEST_SCENARIO: tester has its own limit of $2 and has spent $1.50. Its card says what the limit counts, shows the $2 limit with the button that changes it, and names builder as the agent whose limits count its spend too. builder's $10 is not shown as tester's limit.
  it("shows the sub-agent's own limit and the button that changes it", () => {
    const html = render(TESTER);

    expect(html).toContain(SUB_AGENT_LIMIT_HELP);
    expect(html).not.toContain(AGENT_LIMIT_HELP);
    expect(html).toContain(
      'aria-label="Change the daily spend limit for tester"',
    );
    expect(html).toContain("$2");
    expect(html).not.toContain("$10");
    expect(html).toMatch(
      /This agent is a sub-agent of <button[^>]*>builder<\/button>\. Its spend also counts toward the spend limits of that agent/,
    );
  });

  // TEST_SCENARIO: tester has no limit of its own; builder has one. The card offers to set tester a limit and shows no limit as set: the parent's limit is never read as the sub-agent's.
  it("offers to set a limit when only the parent has one", () => {
    state.status = statusOfTester("with none");
    const html = render(TESTER);

    expect(html).toContain(
      'aria-label="Set a limit on the daily spend of tester"',
    );
    expect(html).not.toContain("Change the daily spend limit");
    expect(html).not.toContain("$10");
  });

  // TEST_SCENARIO: an agent with no parent keeps the card it had: its help says the limit counts its sub-agents too, and no note names another agent.
  it("names no other agent on the card of an agent with no parent", () => {
    state.status = {
      ...statusOfTester("with none"),
      limits: [limit({ kind: "agent", agentId: BUILDER }, 10, 7)],
    };
    const html = render(BUILDER);

    expect(html).toContain(AGENT_LIMIT_HELP);
    expect(html).not.toContain("sub-agent of");
    expect(html).not.toContain("also counts toward");
    expect(html).toContain(
      'aria-label="Change the daily spend limit for builder"',
    );
  });

  // TEST_SCENARIO: the limits listed for tester, across providers and on one provider, are tester's own; a limit set on builder, for the agent or on the same Connection, is in neither list.
  it("lists none of the parent's limits as the sub-agent's", () => {
    const status = statusOfTester("with its own limits");
    const across = agentLevels(status, TESTER, [{ ...KEY, unit: "usd" }]);
    const onKey = agentConnectionLevels(status, TESTER, KEY, "usd");
    const amounts = (view: typeof across) =>
      [view.current, ...view.others.map(({ level }) => level)].map(
        (level) => level && level.amountMicros / DOLLAR,
      );

    expect(amounts(across)).toEqual([2, 3]);
    expect(amounts(onKey)).toEqual([3, 2]);
  });
});
