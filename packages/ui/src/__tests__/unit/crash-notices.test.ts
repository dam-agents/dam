// TEST_OVERVIEW: which agent-list refreshes tell the user that an agent crashed. The termination cause is visible only while the restarted agent is not ready yet, and a refresh usually misses that window. The restart count stays on the agent, so a rising count must raise one notice, naming memory when the cause was OutOfMemory. A count seen on first load, a count that falls when the pod is replaced or the agent hibernates, and a crash already announced from its termination cause raise nothing.
import { describe, expect, it } from "vitest";

import {
  type CrashMark,
  nextCrashNotices,
} from "../../modules/agents/lib/crash-notices.js";

type Watched = Parameters<typeof nextCrashNotices>[1][number];

function agent(overrides: Partial<Watched> = {}): Watched {
  return {
    id: "a1",
    name: "Scout",
    state: "running",
    podRestarts: 0,
    ...overrides,
  };
}

function replay(...snapshots: Watched[][]) {
  let marks: ReadonlyMap<string, CrashMark> = new Map();
  const messages: string[][] = [];
  for (const agents of snapshots) {
    const next = nextCrashNotices(marks, agents);
    marks = next.marks;
    messages.push(next.toasts.map((t) => t.message));
  }
  return messages;
}

describe("nextCrashNotices", () => {
  // TEST_SCENARIO: the agent was killed for memory and is running again before the list refreshed. Only the restart count shows it, and the user must learn it was memory, once.
  it("names memory once when the restart count rises after an OOM kill", () => {
    const oom = agent({ podRestarts: 1, podRestartReason: "OutOfMemory" });
    expect(replay([agent()], [oom], [oom])).toEqual([
      [],
      [
        "Scout ran out of memory and restarted — ask an operator to raise its memory budget",
      ],
      [],
    ]);
  });

  // TEST_SCENARIO: the agent died because its storage is full. The notice must name storage and what to do, not a generic crash.
  it("names full storage as the restart cause", () => {
    expect(
      replay(
        [agent({ podRestarts: 1 })],
        [agent({ podRestarts: 2, podRestartReason: "HomeVolumeFull" })],
      ),
    ).toEqual([
      [],
      [
        "Scout ran out of storage and restarted — ask it to delete files it no longer needs, or request more storage",
      ],
    ]);
  });

  // TEST_SCENARIO: the cause of a restart is one the controller does not name. The user must still learn the agent restarted.
  it("reports an unnamed restart cause as a crash", () => {
    expect(
      replay(
        [agent({ podRestarts: 2 })],
        [agent({ podRestarts: 3, podRestartReason: "ContainerTerminated" })],
      ),
    ).toEqual([[], ["Scout crashed and restarted"]]);
  });

  // TEST_SCENARIO: the page opens on an agent that restarted long ago. That old count is history, not news.
  it("stays quiet about a count seen on first load", () => {
    expect(
      replay([agent({ podRestarts: 4, podRestartReason: "OutOfMemory" })]),
    ).toEqual([[]]);
  });

  // TEST_SCENARIO: an agent's count is the runner's and survives the machine's stop, while hibernation publishes zero. Waking it, here seconds after its user put it to sleep, brings the old count back, which is not a crash; a restart once it runs again still is.
  it("does not report an agent's old count, back after it slept, as a crash", () => {
    const restarted = {
      podRestarts: 1,
      podRestartReason: "GuestStoppedAnswering",
    };
    expect(
      replay(
        [agent(restarted)],
        [agent({ state: "hibernated", podRestarts: 0 })],
        [agent({ ...restarted, state: "starting" })],
        [agent(restarted)],
        [agent({ ...restarted, podRestarts: 2 })],
      ),
    ).toEqual([[], [], [], [], ["Scout stopped responding and restarted"]]);
  });

  // TEST_SCENARIO: a refresh caught the not-ready window and the termination cause was announced. The restart count that follows is the same crash and must not raise a second notice.
  it("does not announce a crash twice", () => {
    expect(
      replay(
        [agent()],
        [
          agent({
            state: "starting",
            podTerminationReason: "out of memory (OOMKilled)",
          }),
        ],
        [agent({ podRestarts: 1, podRestartReason: "OutOfMemory" })],
        [agent({ podRestarts: 2, podRestartReason: "OutOfMemory" })],
      ),
    ).toEqual([
      [],
      ["Scout crashed — out of memory (OOMKilled)"],
      [],
      [
        "Scout ran out of memory and restarted — ask an operator to raise its memory budget",
      ],
    ]);
  });

  // TEST_SCENARIO: an agent with too little memory is killed on every start and never gets ready, so its termination cause stays the same and is never cleared. The cause is visible at a restart count, and the container that replaces it adds one; that step is the crash already announced. Every rise after it is a new kill and must still reach the user.
  it("keeps announcing an agent that is killed again before it is ever ready", () => {
    const killed = (podRestarts: number) =>
      agent({
        state: "starting",
        podRestarts,
        podRestartReason: podRestarts > 0 ? "OutOfMemory" : undefined,
        podTerminationReason: "out of memory (OOMKilled)",
      });
    const again =
      "Scout ran out of memory and restarted — ask an operator to raise its memory budget";
    expect(
      replay([agent()], [killed(0)], [killed(1)], [killed(2)], [killed(3)]),
    ).toEqual([
      [],
      ["Scout crashed — out of memory (OOMKilled)"],
      [],
      [again],
      [again],
    ]);
  });

  // TEST_SCENARIO: one runner OOM kill restarts every running VM agent of the owner at once. The user must get one notice naming them all, not one toast per agent.
  it("announces a runner out-of-memory kill once for all its agents", () => {
    const oom = (id: string, name: string) =>
      agent({
        id,
        name,
        state: "starting",
        podTerminationCode: "RunnerOutOfMemory",
        podTerminationReason: "its owner's VM memory ran out",
      });
    expect(
      replay(
        [
          agent({ id: "a", name: "Ada" }),
          agent({ id: "b", name: "Bo" }),
          agent({ id: "c", name: "Cy" }),
        ],
        [oom("a", "Ada"), oom("b", "Bo"), oom("c", "Cy")],
      ),
    ).toEqual([
      [],
      [
        "Your VM agents ran out of memory together, so Ada, Bo and Cy restarted. Delete an agent you no longer use to free memory.",
      ],
    ]);
  });

  // TEST_SCENARIO: a crash notice that is about one agent is the one surface where the person may ask their assistant about it, so the toast must name the agent it is about and not only describe it.
  it("carries the agent a restart notice is about", () => {
    const first = nextCrashNotices(new Map(), [agent()]);
    const next = nextCrashNotices(first.marks, [
      agent({ podRestarts: 1, podRestartReason: "OutOfMemory" }),
    ]);
    expect(next.toasts).toEqual([
      {
        kind: "warning",
        message:
          "Scout ran out of memory and restarted — ask an operator to raise its memory budget",
        agentId: "a1",
      },
    ]);
  });

  // TEST_SCENARIO: the same holds for the notice that carries a termination cause, so the link reaches both kinds of crash toast.
  it("carries the agent a termination notice is about", () => {
    const next = nextCrashNotices(new Map(), [
      agent({ state: "error", podTerminationReason: "its workspace failed" }),
    ]);
    expect(next.toasts).toMatchObject([{ agentId: "a1" }]);
  });

  // TEST_SCENARIO: one toast stands for several agents at once. There is no single agent to ask about, so it must carry none.
  it("names no single agent on the combined out-of-memory notice", () => {
    const oom = (id: string, name: string) =>
      agent({
        id,
        name,
        state: "starting",
        podTerminationCode: "RunnerOutOfMemory",
        podTerminationReason: "its owner's VM memory ran out",
      });
    const { toasts } = nextCrashNotices(new Map(), [
      oom("a", "Ada"),
      oom("b", "Bo"),
    ]);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]?.agentId).toBeUndefined();
  });

  // TEST_SCENARIO: the runner ran out of memory for one agent only. The notice is still about that agent, so the person may ask about it.
  it("carries the agent a one-agent out-of-memory notice is about", () => {
    const { toasts } = nextCrashNotices(new Map(), [
      agent({
        state: "starting",
        podTerminationCode: "RunnerOutOfMemory",
        podTerminationReason: "its owner's VM memory ran out",
      }),
    ]);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]?.agentId).toBe("a1");
  });

  // TEST_SCENARIO: a start refused for the node's cache or its ports did not
  // TEST_SCENARIO: crash either, and the notice says what ran out and that the
  // TEST_SCENARIO: platform retries by itself.
  it("says a refused start for the node's cache or ports can't start rather than crashed", () => {
    const notices = replay(
      [agent()],
      [
        agent({
          state: "error",
          podTerminationCode: "MachineImageCacheFull",
          podTerminationReason: "the image cache has no room",
        }),
      ],
      [
        agent({
          state: "error",
          podTerminationCode: "MachineOutOfPorts",
          podTerminationReason: "no free machine port",
        }),
      ],
    );
    expect(notices[1]).toEqual([
      "Scout can't start: the server running your agents has no room left in its image cache. Tell an admin — it retries only while the agent is still requested to run.",
    ]);
    expect(notices[2]).toEqual([
      "Scout can't start: every port the server running your agents offers its machines is taken. It retries only while the agent is still requested to run. Deleting a machine that holds a port releases it.",
    ]);
  });

  // TEST_SCENARIO: a VM agent refused for full storage did not crash. The notice must say it can't start and carry the storage next step, without the console tail.
  it("says a storage refusal can't start rather than crashed", () => {
    expect(
      replay(
        [agent()],
        [
          agent({
            state: "error",
            podTerminationCode: "MachineStorageFull",
            podTerminationReason:
              "delete an agent you no longer need\nthe guest console ends:\nboot log",
          }),
        ],
      ),
    ).toEqual([
      [],
      [
        "Scout can't start: your VM agents' storage is full. Delete an agent you no longer need",
      ],
    ]);
  });
});
