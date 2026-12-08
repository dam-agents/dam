import { AGENT_PERMISSIONS, type BudgetVmUsage } from "api-server-api";
import { describe, expect, it } from "vitest";

import { agentUsage } from "../../modules/agents/utils/sandbox-subtitle.js";
import { segmentFill } from "../../modules/budgets/lib/pool-colors.js";
import {
  agentsAtCpuCeiling,
  cpuBar,
  memoryBar,
  poolWarning,
  storageBar,
  storageRows,
  topCpuAgents,
} from "../../modules/budgets/lib/pools.js";
import type { AgentView } from "../../types.js";

/**
 * TEST_OVERVIEW: A pool bar lists each agent's share largest first, folds
 * shares too thin to see, and shows what the pool counts beyond the agents'
 * own shares as one last segment, so the segments always add up to the bar.
 */

const GiB = 1024 ** 3;

const agent = (id: string, state: AgentView["state"] = "running") =>
  ({ id, name: id, state }) as AgentView;

const usage: BudgetVmUsage = {
  memory: { usedBytes: 6 * GiB, limitBytes: 10 * GiB, level: "ok" },
  storage: {
    usedBytes: 95 * GiB,
    usableBytes: 100 * GiB,
    seedBytes: 0,
    level: "critical",
  },
  agents: [
    {
      id: "a",
      memoryUsedBytes: 1 * GiB,
      storageUsedBytes: 10 * GiB,
      cpuMilli: 100,
    },
    {
      id: "b",
      memoryUsedBytes: 3 * GiB,
      storageUsedBytes: 60 * GiB,
      cpuMilli: 900,
    },
    {
      id: "tiny",
      memoryUsedBytes: 0.01 * GiB,
      storageUsedBytes: 0.5 * GiB,
      cpuMilli: 0,
    },
    {
      id: "asleep",
      memoryUsedBytes: 1 * GiB,
      storageUsedBytes: 20 * GiB,
      cpuMilli: 0,
    },
  ],
  observedAt: "",
};

const agents = [
  agent("a"),
  agent("b"),
  agent("tiny"),
  agent("asleep", "hibernated"),
];
const names = (bar: { segments: { label: string }[] }) =>
  bar.segments.map((s) => s.label.split(" · ")[0]);

describe("pool bars", () => {
  it("lists memory by running agents largest first, then headroom, adding up to the use", () => {
    const bar = memoryBar(usage, agents);
    expect(names(bar)).toEqual(["b", "a", "1 more", "Reserved for growth"]);
    expect(bar.segments.reduce((sum, s) => sum + s.fraction, 0)).toBeCloseTo(
      0.6,
    );
  });

  it("counts hibernated agents' storage, and keeps the server's level", () => {
    const bar = storageBar(usage, agents);
    expect(bar.level).toBe("critical");
    expect(names(bar)).toEqual([
      "b",
      "asleep",
      "a",
      "1 more",
      "Logs and system",
    ]);
    expect(bar.segments.reduce((sum, s) => sum + s.fraction, 0)).toBeCloseTo(
      0.95,
    );
  });

  it("lists what fills storage largest first, each agent, the parts beside them and what is left, skipping what takes nothing", () => {
    const rows = storageRows(
      { ...usage, storage: { ...usage.storage, seedBytes: 1.25 * GiB } },
      agents,
    );
    expect(rows.map((r) => [r.label, r.bytes / GiB])).toEqual([
      ["b", 60],
      ["asleep", 20],
      ["a", 10],
      ["Logs and system", 3.25],
      ["Machine disk copies", 1.25],
      ["tiny", 0.5],
    ]);
    expect(rows.find((r) => r.label === "b")?.agent?.id).toBe("b");
    expect(rows.filter((r) => r.homeFull).map((r) => r.label)).toEqual([]);
  });

  it("names the agents whose own storage is full, since their writes are failing", () => {
    const rows = storageRows(
      {
        ...usage,
        agents: usage.agents.map((share) =>
          share.id === "b" ? { ...share, homeFull: true } : share,
        ),
      },
      agents,
    );
    expect(rows.filter((r) => r.homeFull).map((r) => r.label)).toEqual(["b"]);
  });

  it("keeps a full home's row when the runner could not read its disk, since that mark is why the breakdown opens", () => {
    const rows = storageRows(
      {
        ...usage,
        agents: usage.agents.map((share) =>
          share.id === "b"
            ? { ...share, storageUsedBytes: 0, homeFull: true }
            : share,
        ),
      },
      agents,
    );
    expect(rows.find((r) => r.label === "b")).toEqual({
      agent: expect.objectContaining({ id: "b" }),
      label: "b",
      bytes: 0,
      homeFull: true,
    });
  });

  const cpu = (
    over: Partial<NonNullable<BudgetVmUsage["cpu"]>> = {},
  ): NonNullable<BudgetVmUsage["cpu"]> => ({
    limitMilli: 4000,
    usedMilli: 1500,
    poolMilli: 8000,
    machineMilli: 4000,
    throttledPercent: 0,
    pressurePercent: 5,
    congestion: "low",
    level: "ok",
    fill: 0.04,
    ...over,
  });

  it("measures CPU use against the owner's pool, agent by agent, largest first", () => {
    // TEST_SCENARIO: 1.5 of 8 CPU, agent b 0.9 and a 0.1, the 0.5 the runner used beyond them as the last segment; the sleeping agent and the idle one are left out. The level stays the congestion's.
    expect(cpuBar(cpu(), usage, agents)).toEqual({
      level: "ok",
      segments: [
        {
          agentId: "b",
          label: "b · 0.9 CPU",
          fraction: 900 / 8000,
          filled: true,
        },
        {
          agentId: null,
          label: "1 more · 0.1 CPU",
          fraction: 100 / 8000,
          filled: false,
        },
        {
          agentId: null,
          label: "Runner and system · 0.5 CPU",
          fraction: 500 / 8000,
          filled: false,
        },
      ],
    });
  });

  it("takes the runner's limit as the pool when the server sends none", () => {
    const bar = cpuBar(
      cpu({ poolMilli: undefined, usedMilli: 1000 }),
      usage,
      agents,
    );
    expect(bar.segments[0]).toMatchObject({
      agentId: "b",
      fraction: 900 / 4000,
    });
  });

  it("shows the congestion fill when there is nothing to measure use against", () => {
    const bar = cpuBar(
      cpu({
        poolMilli: undefined,
        limitMilli: 0,
        congestion: "high",
        level: "critical",
        fill: 0.5,
      }),
      usage,
      agents,
    );
    expect(bar).toEqual({
      level: "critical",
      segments: [
        {
          agentId: null,
          label: "High congestion",
          fraction: 0.5,
          filled: true,
        },
      ],
    });
  });

  it("names an agent at its own machine's vCPUs, and nobody when the install does not say them", () => {
    // TEST_SCENARIO: with 1-vCPU machines, b at 0.9 is at its ceiling and a at 0.1 is not; without machineMilli nobody is named.
    const at = (machineMilli?: number) =>
      agentsAtCpuCeiling({ ...usage, cpu: cpu({ machineMilli }) }, agents).map(
        (a) => a.id,
      );
    expect(at(1000)).toEqual(["b"]);
    expect(at(4000)).toEqual([]);
    expect(at(undefined)).toEqual([]);
  });

  it("names the agents using the most CPU", () => {
    expect(topCpuAgents(usage, agents).map((a) => a.id)).toEqual(["b", "a"]);
  });
});

describe("a pool's warning text", () => {
  const advice = "Delete an agent you no longer use to free up memory.";
  const fact = "Idle agents are put to sleep automatically to make room.";

  it("adds what the platform does, and the Slack login for an unlinked user, only at critical", () => {
    // TEST_SCENARIO: warning shows the advice alone, even for an unlinked user; critical adds the fact, and the invite only with a login command.
    expect(poolWarning("warning", advice, fact, "/platform login")).toBe(
      advice,
    );
    expect(poolWarning("critical", advice, fact)).toBe(`${advice} ${fact}`);
    expect(poolWarning("critical", advice, fact, "/platform login")).toBe(
      `${advice} ${fact} Run /platform login in Slack to get alerts like this there.`,
    );
  });
});

describe("agent usage", () => {
  const fullAgent: AgentView = {
    id: "agent",
    name: "Code Guardian",
    avatar: null,
    templateId: "claude-code",
    templateUpdate: null,
    features: { liveUpdates: true },
    kbTemplateId: null,
    starterKit: null,
    starterKitOnboarded: null,
    image: "registry.example/agents/default:old",
    requireConnectionAddress: false,
    webSearchControl: false,
    whisper: true,
    grantedSecretIds: [],
    grantedConnectionIds: ["provider"],
    stopRequested: false,
    disabled: false,
    overBudget: false,
    state: "hibernated",
    podRestarts: 0,
    contributionFailures: [],
    unsupportedContributionKinds: [],
    workspaceFailures: [],
    channels: [],
    spawnedBy: null,
    environmentOf: null,
    access: { role: "owner", editors: [], permissions: [...AGENT_PERMISSIONS] },
  };
  const poolUsage = (memoryUsedBytes: number, storageUsedBytes: number) => ({
    memory: { usedBytes: 0, limitBytes: 0, level: "ok" as const },
    storage: {
      usedBytes: 0,
      usableBytes: 0,
      seedBytes: 0,
      level: "ok" as const,
    },
    agents: [{ id: "agent", memoryUsedBytes, storageUsedBytes, cpuMilli: 0 }],
    observedAt: "",
  });

  // TEST_SCENARIO: an agent shows its own measured memory and storage as figures, and a figure not measured, zero, or a sleeping agent's memory is left out.
  it("shows an agent's own share of its pools, and nothing it has not measured", () => {
    const running = { ...fullAgent, state: "running" as const };
    expect(
      agentUsage(running, poolUsage(1.5 * 1024 ** 3, 8 * 1024 ** 3)),
    ).toEqual({
      memoryBytes: 1.5 * 1024 ** 3,
      storageBytes: 8 * 1024 ** 3,
    });
    expect(agentUsage(running, poolUsage(0, 8 * 1024 ** 3))).toEqual({
      memoryBytes: null,
      storageBytes: 8 * 1024 ** 3,
    });
    expect(
      agentUsage(
        { ...running, state: "hibernated" },
        poolUsage(512 * 1024 ** 2, 0),
      ),
    ).toBeNull();
    expect(agentUsage(running)).toBeNull();
  });
});

describe("segmentFill", () => {
  // TEST_SCENARIO: at ok the rest of the bar stays a neutral tint of the foreground colour.
  it("keeps the rest neutral at ok", () => {
    expect(segmentFill("ok", false)).toContain("foreground");
    expect(segmentFill("ok", false)).not.toContain("amber");
  });

  // TEST_SCENARIO: at warning and critical the rest takes a tint of the level colour, distinct from an agent's own share.
  it.each([
    ["warning", "amber"],
    ["critical", "red"],
  ] as const)("tints the rest at %s", (level, hue) => {
    expect(segmentFill(level, false)).toContain(hue);
    expect(segmentFill(level, true)).toContain(hue);
    expect(segmentFill(level, false)).not.toBe(segmentFill(level, true));
  });
});
