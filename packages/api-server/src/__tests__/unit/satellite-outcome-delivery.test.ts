import { describe, expect, it, vi } from "vitest";
import {
  createOutcomeDelivery,
  createOutcomeWakeRetry,
} from "../../modules/satellites/services/outcome-delivery.js";
import { createSatelliteWorkerOps } from "../../modules/satellites/services/worker-ops.js";
import type { JobRow } from "../../modules/satellites/domain/types.js";
import { createAgentsRepository } from "../../modules/agents/infrastructure/agents-repository.js";
import { createLiveAgentStateCache } from "../../modules/agents/infrastructure/agent-state-cache.js";
import type { KubeObject } from "../../modules/agents/infrastructure/k8s.js";
import { fakeK8s } from "../helpers/fake-k8s.js";
import { stubFileChannel } from "../helpers/satellite-fakes.js";

/**
 * TEST_OVERVIEW: Wake on finish. A Job outlives the turn that started it, so a
 * terminal outcome wakes the Agent with a synthetic prompt carrying what the
 * wait tool would have returned. Two rules keep that from becoming noise, and
 * both are load-bearing because there is no opt-out: an outcome already
 * delivered never wakes, so an Agent sitting in wait does not also get a second
 * turn about the same Job; and simultaneous finishes coalesce into one turn
 * through a single atomic claim rather than a timer. A large Job Log is handed
 * over as a path into the Agent's own sandbox instead of being inlined, and an
 * Agent that cannot be woken — parked over budget — still keeps its turn queued.
 * An Agent the user stopped is not woken behind their back: its turn waits in
 * the outbox, and its Jobs are marked woken so the hourly retry leaves it alone.
 */

function job(patch: Partial<JobRow> = {}): JobRow {
  return {
    owner: "alice",
    satellite: "gpu-box",
    sequence: 7,
    agentId: "agent-1",
    sessionId: null,
    tool: "run",
    args: { cmd: ["./process.sh", "sales.db"] },
    status: "done",
    isError: false,
    exitCode: 0,
    output: "all good",
    images: [],
    truncated: false,
    reason: null,
    cancelRequested: false,
    cancelSentAt: null,
    deliveredAt: null,
    wokeAt: null,
    awaitedUntil: null,
    startedAt: new Date(),
    endedAt: new Date(),
    createdAt: new Date(),
    ...patch,
  };
}

function harness(claimed: JobRow[][]) {
  const events: { agentId: string; id: string; payload: unknown }[] = [];
  const woken: string[] = [];
  const released: number[] = [];
  let call = 0;
  const deliver = createOutcomeDelivery({
    pairFields: async () => ({}),
    repo: {
      claimUndeliveredOutcomes: async () => claimed[call++] ?? [],
      releaseOutcomes: async (_o: string, _s: string, sequences: number[]) => {
        released.push(...sequences);
      },
      agentsWithPendingOutcomes: async () => [],
      markWoken: async () => {},
      undeliveredFor: async () => [],
    } as never,
    bump: async (agentId, list) => {
      for (const e of list)
        events.push({ agentId, id: e.id, payload: e.payload });
      return 1;
    },
    enqueue: async () => {},
    wakeUnlessStopped: async (agentId) => {
      woken.push(agentId);
      return true;
    },
    spillLog: async (_agent, ref) =>
      `/home/agent/.dam/satellite-jobs/${ref}.log`,
    log: () => {},
  });
  return { deliver, events, woken, released };
}

function task(payload: unknown): string {
  return (payload as { task: string }).task;
}

describe("waking an agent with a finished job", () => {
  it("sends one turn carrying the outcome, and wakes the agent", async () => {
    const { deliver, events, woken } = harness([[job()]]);
    expect(await deliver("agent-1")).toBe(true);
    expect(events).toHaveLength(1);
    expect(task(events[0]?.payload)).toContain("gpu-box#7");
    expect(task(events[0]?.payload)).toContain("exit 0");
    expect(task(events[0]?.payload)).toContain("all good");
    expect(woken).toEqual(["agent-1"]);
  });

  /**
   * TEST_SCENARIO: The agent-runtime reads an event id as a dedupe key, a
   * colon, and the epoch milliseconds the event fired at. An id with no
   * timestamp after its last colon is settled without running, so a turn with
   * a bare UUID id reached the agent and was dropped while the Job still read
   * as delivered and woken. The id must end in a timestamp.
   */
  it("gives the turn an id the agent-runtime can read a timestamp from", async () => {
    const before = Date.now();
    const { deliver, events } = harness([[job()]]);
    await deliver("agent-1");
    const id = events[0]?.id ?? "";
    const cut = id.lastIndexOf(":");
    expect(id.slice(0, cut)).toBe("satellite-outcome:agent-1:gpu-box#7");
    const ts = Number(id.slice(cut + 1));
    expect(Number.isInteger(ts)).toBe(true);
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(Date.now());
  });

  /**
   * TEST_SCENARIO: Two turns for one agent can be written in the same
   * millisecond: the lease sweep delivers one turn per expired Job in a loop,
   * and two Satellites can report at once. The outbox drops an event whose id
   * already exists, and the runtime skips an event whose timestamp is not
   * newer than the last run for its key. A key per agent would lose the second
   * turn either way, with both Jobs recorded as told. The key names the turn's
   * first Job, which no other turn carries, so neither can drop it.
   */
  it("keeps two turns written in the same millisecond apart", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-24T06:00:00.000Z"));
    try {
      const { deliver, events } = harness([
        [job({ satellite: "gpu-box", sequence: 7 })],
        [job({ satellite: "build-farm", sequence: 3 })],
      ]);
      await deliver("agent-1");
      await deliver("agent-1");
      const [first, second] = events.map((e) => e.id);
      const key = (id = "") => id.slice(0, id.lastIndexOf(":"));
      expect(first).not.toBe(second);
      expect(key(first)).not.toBe(key(second));
    } finally {
      vi.useRealTimers();
    }
  });

  it("carries why a job ended and what it printed, not one or the other", async () => {
    const { deliver, events } = harness([
      [
        job({
          status: "cancelled",
          exitCode: null,
          reason: "cancelled before it started",
          output: "rows written: 4021",
        }),
      ],
    ]);
    await deliver("agent-1");
    const text = task(events[0]?.payload);
    expect(text).toContain("cancelled before it started");
    expect(
      text,
      "a killed job's output is the only record of what it did before it died",
    ).toContain("rows written: 4021");
  });

  it("coalesces simultaneous finishes into a single turn", async () => {
    const { deliver, events } = harness([
      [job({ sequence: 7 }), job({ sequence: 8 }), job({ sequence: 9 })],
    ]);
    await deliver("agent-1");
    expect(events).toHaveLength(1);
    const text = task(events[0]?.payload);
    expect(text).toContain("3 satellite jobs");
    for (const ref of ["gpu-box#7", "gpu-box#8", "gpu-box#9"])
      expect(text).toContain(ref);
  });

  it("tells the agent only what fits, and leaves the rest claimable", async () => {
    const big = "x".repeat(4000);
    const { deliver, events, released } = harness([
      Array.from({ length: 40 }, (_, i) =>
        job({ sequence: i + 1, output: big }),
      ),
    ]);
    await deliver("agent-1");
    const text = task(events[0]?.payload);
    expect(text.length).toBeLessThan(80_000);
    expect(
      released.length,
      "a row claimed but trimmed out of the turn would never be told",
    ).toBeGreaterThan(0);
    for (const sequence of released)
      expect(text).not.toContain(`gpu-box#${sequence} `);
  });

  it("does not wake for an outcome already delivered", async () => {
    const { deliver, events, woken } = harness([[]]);
    expect(await deliver("agent-1")).toBe(false);
    expect(events).toHaveLength(0);
    expect(woken).toHaveLength(0);
  });

  it("hands over a path instead of the text when the log is large", async () => {
    const { deliver, events } = harness([[job({ output: "x".repeat(5000) })]]);
    await deliver("agent-1");
    const text = task(events[0]?.payload);
    expect(text).toContain(".dam/satellite-jobs/gpu-box#7.log");
    expect(text).not.toContain("x".repeat(5000));
  });

  /**
   * TEST_SCENARIO: A synthetic turn is text, so an image cannot ride it. The
   * Agent must still learn the picture exists and where to get it, or a tool
   * whose whole answer was a plot would read as having answered nothing.
   */
  it("names the image and the tool that shows it, since a turn cannot carry one", async () => {
    const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
    const { deliver, events } = harness([
      [job({ images: [{ type: "image", data, mimeType: "image/png" }] })],
    ]);
    await deliver("agent-1");
    const text = task(events[0]?.payload);
    expect(text).toContain("gpu_box__get");
    expect(text).not.toContain(data);
  });

  it("reports an interrupted job by its reason rather than pretending it finished", async () => {
    const { deliver, events } = harness([
      [
        job({
          status: "interrupted",
          exitCode: null,
          output: null,
          reason: "lost its worker; the command may have completed",
        }),
      ],
    ]);
    await deliver("agent-1");
    const text = task(events[0]?.payload);
    expect(text).toContain("interrupted");
    expect(text).toContain("may have completed");
  });

  it("still records the turn when the agent cannot be woken", async () => {
    const events: unknown[] = [];
    const deliver = createOutcomeDelivery({
      pairFields: async () => ({}),
      repo: {
        claimUndeliveredOutcomes: async () => [job()],
        markWoken: async () => {},
      } as never,
      bump: async (_agentId, list) => {
        events.push(...list);
        return 1;
      },
      enqueue: async () => {},
      wakeUnlessStopped: async () => {
        throw new Error("over budget");
      },
      spillLog: async () => null,
      log: () => {},
    });
    expect(await deliver("agent-1")).toBe(true);
    expect(events).toHaveLength(1);
  });
});

describe("reporting an outcome reaches the wake", () => {
  it("leaves the claim to delivery, so a reported job still wakes the agent", async () => {
    const rows = [job({ status: "running", deliveredAt: null })];
    const repo = {
      settle: async () => {
        rows[0] = { ...rows[0]!, status: "done" };
        return rows[0]!;
      },
      claimUndeliveredOutcomes: async () => {
        const undelivered = rows.filter((r) => r.deliveredAt === null);
        rows[0] = { ...rows[0]!, deliveredAt: new Date() };
        return undelivered;
      },
      markWoken: async () => {},
      touch: async () => {},
    };
    const events: unknown[] = [];
    const deliver = createOutcomeDelivery({
      pairFields: async () => ({}),
      repo: repo as never,
      bump: async (_agentId, list) => {
        events.push(...list);
        return 1;
      },
      enqueue: async () => {},
      wakeUnlessStopped: async () => true,
      spillLog: async () => null,
      log: () => {},
    });

    const workerOps = createSatelliteWorkerOps({
      repo: repo as never,
      fileChannel: stubFileChannel(),
      maxConcurrentCeiling: 64,
      deliverOutcome: async ({ agentId }) => {
        await deliver(agentId);
      },
    });

    await workerOps.report("alice", {
      satellite: "gpu-box",
      sequence: 7,
      incarnation: "11111111-1111-4111-8111-111111111111",
      outcome: {
        status: "done",
        isError: false,
        exitCode: 0,
        output: "ok",
        images: [],
        truncated: false,
      },
    });

    expect(
      events,
      "report must not consume the claim delivery needs",
    ).toHaveLength(1);
  });
});

describe("an agent that could not be woken", () => {
  it("stays findable by the retry, because the wake is recorded apart from the claim", async () => {
    const woken: string[] = [];
    const stamped: { satellite: string; sequence: number }[][] = [];
    let wakeWorks = false;
    const deliver = createOutcomeDelivery({
      pairFields: async () => ({}),
      repo: {
        claimUndeliveredOutcomes: async () => [job()],
        markWoken: async (_agentId: string, refs: never[]) => {
          stamped.push(refs);
        },
      } as never,
      bump: async () => 1,
      enqueue: async () => {},
      wakeUnlessStopped: async (agentId) => {
        if (!wakeWorks) throw new Error("over budget");
        woken.push(agentId);
        return true;
      },
      spillLog: async () => null,
      log: () => {},
    });

    expect(await deliver("agent-1")).toBe(true);
    expect(woken, "the agent was over budget").toEqual([]);
    expect(
      stamped,
      "nothing may be stamped woken when no wake happened",
    ).toEqual([]);

    wakeWorks = true;
    const retry = createOutcomeWakeRetry(
      {
        pairFields: async () => ({}),
        repo: {
          agentsWithPendingOutcomes: async () => ["agent-1"],
          undeliveredFor: async () => [{ satellite: "gpu-box", sequence: 7 }],
          markWoken: async (_agentId: string, refs: never[]) => {
            stamped.push(refs);
          },
        } as never,
        bump: async () => 1,
        enqueue: async () => {},
        wakeUnlessStopped: async (agentId) => {
          woken.push(agentId);
          return true;
        },
        spillLog: async () => null,
        log: () => {},
      },
      async () => false,
    );

    await retry();
    expect(
      woken,
      "the hourly sweep must reach it once the budget frees",
    ).toEqual(["agent-1"]);
    expect(stamped[0]).toEqual([{ satellite: "gpu-box", sequence: 7 }]);
  });
});

describe("one job owes one turn", () => {
  it("keeps the claim when the turn was written but the enqueue failed", async () => {
    const released: number[] = [];
    const deliver = createOutcomeDelivery({
      pairFields: async () => ({}),
      repo: {
        claimUndeliveredOutcomes: async () => [job()],
        markWoken: async () => {},
        releaseOutcomes: async (
          _o: string,
          _s: string,
          sequences: number[],
        ) => {
          released.push(...sequences);
        },
      } as never,
      bump: async () => 1,
      enqueue: async () => {
        throw new Error("redis is down");
      },
      wakeUnlessStopped: async () => true,
      spillLog: async () => null,
      log: () => {},
    });

    expect(await deliver("agent-1")).toBe(true);
    expect(
      released,
      "the event is durable once bump commits; releasing would announce it twice",
    ).toEqual([]);
  });

  it("releases the claim when no turn was written at all", async () => {
    const released: number[] = [];
    const deliver = createOutcomeDelivery({
      pairFields: async () => ({}),
      repo: {
        claimUndeliveredOutcomes: async () => [job()],
        markWoken: async () => {},
        releaseOutcomes: async (
          _o: string,
          _s: string,
          sequences: number[],
        ) => {
          released.push(...sequences);
        },
      } as never,
      bump: async () => {
        throw new Error("postgres is down");
      },
      enqueue: async () => {},
      wakeUnlessStopped: async () => true,
      spillLog: async () => null,
      log: () => {},
    });

    expect(await deliver("agent-1")).toBe(false);
    expect(
      released,
      "nothing was written, so it must be announceable again",
    ).toEqual([7]);
  });
});

describe("the hourly sweep", () => {
  it("announces an outcome nobody claimed, rather than waking an agent with nothing to read", async () => {
    const announced: string[] = [];
    const woken: string[] = [];
    const retry = createOutcomeWakeRetry(
      {
        pairFields: async () => ({}),
        repo: {
          agentsWithPendingOutcomes: async () => ["agent-1"],
          undeliveredFor: async () => [],
          markWoken: async () => {},
        } as never,
        bump: async () => 1,
        enqueue: async () => {},
        wakeUnlessStopped: async (agentId) => {
          woken.push(agentId);
          return true;
        },
        spillLog: async () => null,
        log: () => {},
      },
      async (agentId) => {
        announced.push(agentId);
        return true;
      },
    );

    await retry();
    expect(announced).toEqual(["agent-1"]);
    expect(
      woken,
      "announcing already wakes; a bare wake would find nothing",
    ).toEqual([]);
  });
});

describe("the sweep never wakes blindly", () => {
  it("skips an agent whose outcome was released, leaving it to be announced", async () => {
    const woken: string[] = [];
    const retry = createOutcomeWakeRetry(
      {
        pairFields: async () => ({}),
        repo: {
          agentsWithPendingOutcomes: async () => ["agent-1"],
          undeliveredFor: async () => [],
          markWoken: async () => {},
        } as never,
        bump: async () => 1,
        enqueue: async () => {},
        wakeUnlessStopped: async (agentId) => {
          woken.push(agentId);
          return true;
        },
        spillLog: async () => null,
        log: () => {},
      },
      async () => false,
    );

    await retry();
    expect(woken, "no turn exists, so a wake would find nothing").toEqual([]);
  });
});

describe("an agent the user stopped", () => {
  it("keeps its stop: the turn waits, and the sweep does not wake it later", async () => {
    const stamp = "2026-10-09T10:00:00.000Z";
    const { client, store } = fakeK8s([
      {
        metadata: {
          name: "agent-1",
          annotations: { "agent-platform.ai/stop-requested": stamp },
        },
        spec: { name: "agent-1" },
      } as KubeObject,
    ]);
    const agents = createAgentsRepository(
      client,
      createLiveAgentStateCache(client),
    );
    const unwoken = new Set(["gpu-box#7"]);
    const events: unknown[] = [];
    const deps = {
      pairFields: async () => ({}),
      repo: {
        claimUndeliveredOutcomes: async () => [job()],
        agentsWithPendingOutcomes: async () => ["agent-1"],
        undeliveredFor: async () =>
          [...unwoken].map(() => ({ satellite: "gpu-box", sequence: 7 })),
        markWoken: async (
          _agentId: string,
          refs: { satellite: string; sequence: number }[],
        ) => {
          for (const r of refs) unwoken.delete(`${r.satellite}#${r.sequence}`);
        },
      } as never,
      bump: async (_agentId: string, list: unknown[]) => {
        events.push(...list);
        return 1;
      },
      enqueue: async () => {},
      wakeUnlessStopped: (agentId: string) => agents.wakeUnlessStopped(agentId),
      spillLog: async () => null,
      log: () => {},
    };

    expect(await createOutcomeDelivery(deps)("agent-1")).toBe(true);
    await createOutcomeWakeRetry(deps, async () => false)();

    const annotations = store.get("agent-1")?.metadata?.annotations;
    expect(events, "the turn is still written for the next wake").toHaveLength(
      1,
    );
    expect(
      annotations?.["agent-platform.ai/stop-requested"],
      "a stop wins over the outcome's wake",
    ).toBe(stamp);
    expect(annotations?.["agent-platform.ai/last-activity"]).toBeUndefined();
    expect(
      [...unwoken],
      "the jobs are stamped woken, so the hourly sweep leaves the agent stopped",
    ).toEqual([]);
  });
});
