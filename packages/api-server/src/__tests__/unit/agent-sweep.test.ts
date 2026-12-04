// TEST_OVERVIEW: the Agent Sweep deletes a sweepable Agent once it has slept past its lifetime, a throwaway one as soon as it sleeps, and only while the controller would not run it: a pin or an activity time inside its idle window holds it. Eligibility reads one Agent through the platform's own mapper, so a pending wake and a pin are the fields the sweep really sees. It deletes through the owner's Agents service, which scopes the delete to the owner's Agent, but as itself: the delete log row names the sweep as a system actor, never the owner as a person.
import { describe, expect, test, vi } from "vitest";

const securityLog = vi.fn();
vi.mock("../../core/security-log.js", () => ({ securityLog }));

const { AGENT_SWEEP_ACTOR, createAgentSweep } =
  await import("../../modules/agents/services/agent-sweep.js");
const { createAgentsService } =
  await import("../../modules/agents/services/agents-service.js");
const { parseInfraAgent } =
  await import("../../modules/agents/infrastructure/agent-mappers.js");
import type { InfraAgent } from "../../modules/agents/infrastructure/agent-mappers.js";
import {
  ANN_SWEEPABLE,
  INVOCATIONS_ACTIVE_KEY,
  LABEL_OWNER,
  LAST_ACTIVITY_KEY,
  READY_REASON_HIBERNATED,
} from "../../modules/agents/infrastructure/labels.js";

type AgentsDeps = Parameters<typeof createAgentsService>[0];

const MINUTE = 60_000;
const IDLE_MS = 15 * MINUTE;
const ago = (ms: number) => new Date(Date.now() - ms);

function agent(id: string, fields: Partial<InfraAgent>): InfraAgent {
  return {
    id,
    name: id,
    spec: { name: id },
    owner: "owner-1",
    sweepable: true,
    lifetimeMs: 0,
    hibernated: false,
    pinned: false,
    quietSince: ago(60 * MINUTE),
    ...fields,
  } as InfraAgent;
}

function sleepingAgent(
  id: string,
  hibernatedSince: Date,
  annotations: Record<string, string> = {},
  spec: Record<string, unknown> = {},
) {
  return parseInfraAgent({
    metadata: {
      name: id,
      labels: { [LABEL_OWNER]: "owner-1" },
      annotations: { [ANN_SWEEPABLE]: "true", ...annotations },
    },
    spec,
    status: {
      conditions: [
        {
          type: "Ready",
          status: "False",
          reason: READY_REASON_HIBERNATED,
          lastTransitionTime: hibernatedSince.toISOString(),
        },
      ],
    },
  });
}

function sweepOver(
  listed: InfraAgent[],
  live: Map<string, InfraAgent>,
  deleted: string[],
  idleTimeoutMs = IDLE_MS,
) {
  return createAgentSweep({
    listAgents: async () => listed,
    getAgent: async (id) => live.get(id) ?? null,
    agentsFor: (owner, as) => agentsServiceFor(owner, as, deleted),
    idleTimeoutMs,
  });
}

function agentsServiceFor(
  owner: string,
  as: { actor: string; actorKind: "user" | "system" },
  deleted: string[],
) {
  return createAgentsService({
    owner,
    ...as,
    repo: {
      delete: async (id: string) => {
        deleted.push(id);
        return true;
      },
    } as unknown as AgentsDeps["repo"],
    cleanupHooks: [],
  } as unknown as AgentsDeps);
}

describe("the Agent Sweep", () => {
  // TEST_SCENARIO: a throwaway target that went to sleep is deleted on the next tick; one still awake, which is what a target waiting for its run to start is kept, is left for its run.
  test("deletes a sleeping throwaway Agent and leaves an awake one", async () => {
    const deleted: string[] = [];
    const listed = [
      sleepingAgent("asleep", ago(MINUTE), {
        [LAST_ACTIVITY_KEY]: ago(60 * MINUTE).toISOString(),
      }),
      agent("awake", { hibernated: false }),
      agent("not-sweepable", { hibernated: true, sweepable: false }),
    ];
    const sweep = sweepOver(
      listed,
      new Map(listed.map((a) => [a.id, a])),
      deleted,
    );

    await sweep.tick();

    expect(deleted).toEqual(["asleep"]);
  });

  // TEST_SCENARIO: the idle checker decided on activity it read before a wake landed, so Ready flips to Hibernated after the newer activity arrived: the controller will start the machine again, so the Agent keeps its disk for its run.
  test("leaves a hibernated Agent whose wake landed before Ready flipped", async () => {
    const deleted: string[] = [];
    const waking = sleepingAgent("waking", ago(10_000), {
      [LAST_ACTIVITY_KEY]: ago(30_000).toISOString(),
    });
    const sweep = sweepOver([waking], new Map([[waking.id, waking]]), deleted);

    await sweep.tick();

    expect(deleted).toEqual([]);
  });

  // TEST_SCENARIO: activity older than the idle window is no wake at all — a machine that never started during a long outage is not started now — so the Agent is still due.
  test("deletes a hibernated Agent whose activity is older than its idle window", async () => {
    const deleted: string[] = [];
    const stale = sleepingAgent("stale", ago(60 * MINUTE), {
      [LAST_ACTIVITY_KEY]: ago(40 * MINUTE).toISOString(),
    });
    const sweep = sweepOver([stale], new Map([[stale.id, stale]]), deleted);

    await sweep.tick();

    expect(deleted).toEqual(["stale"]);
  });

  // TEST_SCENARIO: the idle window is not whole minutes, and a window rounded down to them would take a machine the controller still keeps: 65 seconds of silence inside a 75-second install window, and the same inside a 75-second override of the Agent's own, both stay.
  test("keeps an Agent whose activity is inside a window that is not whole minutes", async () => {
    const deleted: string[] = [];
    const slept = ago(2 * MINUTE);
    const quietFor = { [LAST_ACTIVITY_KEY]: ago(65_000).toISOString() };
    const install = sleepingAgent("install-window", slept, quietFor);
    const own = sleepingAgent("own-window", slept, quietFor, {
      hibernationTimeout: "75s",
    });

    await sweepOver(
      [install],
      new Map([[install.id, install]]),
      deleted,
      75_000,
    ).tick();
    await sweepOver([own], new Map([[own.id, own]]), deleted).tick();

    expect(deleted).toEqual([]);
  });

  // TEST_SCENARIO: an open Session or a running Invocation holds its Agent awake, so a hibernated read of a pinned Agent is the controller not caught up yet and not a target to delete.
  test("leaves a hibernated Agent that is pinned", async () => {
    const deleted: string[] = [];
    const pinned = sleepingAgent("pinned", ago(MINUTE), {
      [INVOCATIONS_ACTIVE_KEY]: "true",
      [LAST_ACTIVITY_KEY]: ago(60 * MINUTE).toISOString(),
    });
    const sweep = sweepOver([pinned], new Map([[pinned.id, pinned]]), deleted);

    await sweep.tick();

    expect(deleted).toEqual([]);
  });

  // TEST_SCENARIO: the fleet listing is a snapshot, so an Agent that woke after it is still listed as sleeping: the delete reads that Agent again first and leaves it for its run.
  test("leaves an Agent that stopped being due after the listing", async () => {
    const deleted: string[] = [];
    const asleep = agent("asleep", { hibernated: true });
    const woke = { ...asleep, hibernated: false };
    const sweep = sweepOver([asleep], new Map([[asleep.id, woke]]), deleted);

    await sweep.tick();

    expect(deleted).toEqual([]);
  });

  // TEST_SCENARIO: the delete is the platform's, so its delete log row says the sweep made it and that the actor is a system, not the owner's sub as a user.
  test("logs its delete as the sweep, not as the owner", async () => {
    securityLog.mockClear();
    const asleep = agent("asleep", { hibernated: true });
    const sweep = sweepOver([asleep], new Map([[asleep.id, asleep]]), []);

    await sweep.tick();

    const rows = securityLog.mock.calls.filter(
      ([, event]) => event === "agent.delete",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]![2]).toMatchObject({
      actor: AGENT_SWEEP_ACTOR.actor,
      actorKind: "system",
      agentId: "asleep",
    });
  });

  // TEST_SCENARIO: a person's delete through the same service still reads as theirs.
  test("a delete by the owner still logs the owner as a user", async () => {
    securityLog.mockClear();
    const agents = createAgentsService({
      owner: "owner-1",
      actor: "owner-1",
      repo: {
        delete: async () => true,
      } as unknown as AgentsDeps["repo"],
      cleanupHooks: [],
    } as unknown as AgentsDeps);

    await agents.delete("agent-1");

    const rows = securityLog.mock.calls.filter(
      ([, event]) => event === "agent.delete",
    );
    expect(rows[0]![2]).toMatchObject({
      actor: "owner-1",
      actorKind: "user",
    });
  });
});
