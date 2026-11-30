import { describe, expect, it, vi } from "vitest";
import type { KubeObject } from "../../modules/agents/infrastructure/k8s.js";
import type { AgentRows } from "../../modules/agent-store/rows.js";
import { rowsFromResource } from "../../modules/agent-store/rows.js";

// TEST_OVERVIEW: the row-backed cache is what announces an Agent to the rest of the api-server — the browser hint, the Ready watch, the out-of-memory report and the removal event all hang off its observations. A relist reads the whole fleet every thirty seconds, and the one thing it must not do is announce an Agent that did not change: that is a hint per Agent per relist, waking every reader of it onto a refetch.

const rowsOf = (patch: Partial<KubeObject>): AgentRows => {
  const resource: KubeObject = {
    metadata: {
      name: "agent-abc",
      uid: "0f8fad5b-d9cb-469f-a165-70867728950e",
      generation: 12,
      creationTimestamp: "2026-10-01T08:00:00Z",
      labels: { "agent-platform.ai/owner": "sub-1" },
      annotations: {
        "agent-platform.ai/last-activity": "2026-10-24T10:00:00Z",
      },
    } as unknown as KubeObject["metadata"],
    spec: {
      image: "agent:1",
      name: "Doc helper",
      resources: { limits: { cpu: "1500m", memory: "6Gi" } },
      backend: { type: "vm" },
    },
    status: {
      observedGeneration: 12,
      conditions: [
        {
          type: "Ready",
          status: "True",
          reason: "MachineReady",
          message: "the machine answers",
          observedGeneration: 12,
          lastTransitionTime: "2026-10-24T09:00:00Z",
        },
      ],
    },
    ...patch,
  } as KubeObject;
  const mapping = rowsFromResource(
    resource,
    { cpuLimit: "1", memoryLimit: "2Gi" },
    "2026-10-24T12:00:00.000Z",
  );
  if (!mapping.rows) throw new Error("the fixture is refused as rows");
  return mapping.rows;
};

const world = async () => {
  let fleet: AgentRows[] = [rowsOf({})];
  const observed: Array<{ kind: string; id: string | undefined }> = [];
  vi.resetModules();
  vi.doMock("../../modules/agent-store/control-read.js", () => ({
    readAgentRows: async () => fleet,
    readOneAgent: async (_db: unknown, id: string) =>
      fleet.find((row) => row.agent.id === id) ?? null,
  }));
  const { createControlAgentStateCache } =
    await import("../../modules/agent-store/cache.js");
  const cache = createControlAgentStateCache({
    db: {
      transaction: async (fn: (tx: unknown) => unknown) => fn({}),
    } as never,
    feed: {
      start: async () => {},
      stop: async () => {},
      whenChanged: () => ({
        changed: new Promise<void>(() => {}),
        cancel() {},
      }),
    },
    observe: (kind, obj) =>
      void observed.push({ kind, id: obj.metadata?.name }),
    log: () => {},
  });
  return {
    cache,
    observed,
    setFleet: (next: AgentRows[]) => {
      fleet = next;
    },
  };
};

describe("the row-backed Agent cache", () => {
  // TEST_SCENARIO: The relist exists as a drift backstop, and an idle fleet is what it almost always sees. A relist that finds every row exactly as it left it must announce nothing, or every owner's browser refetches its Agents every thirty seconds for no change at all. Before the fix this observed one `update` per Agent per relist.
  it("announces nothing when a relist finds an unchanged fleet", async () => {
    const { cache, observed } = await world();
    await cache.snapshot();
    expect(observed).toEqual([{ kind: "add", id: "agent-abc" }]);
    await cache.snapshot();
    await cache.snapshot();
    expect(observed).toEqual([{ kind: "add", id: "agent-abc" }]);
  });

  // TEST_SCENARIO: The backstop's whole point is a change whose notification was missed. A row that moved while nothing announced it must still be announced by the next relist, and so must a row that appeared or went.
  it("announces what a relist finds changed, added or gone", async () => {
    const { cache, observed, setFleet } = await world();
    await cache.snapshot();
    setFleet([
      rowsOf({
        metadata: {
          name: "agent-abc",
          uid: "0f8fad5b-d9cb-469f-a165-70867728950e",
          generation: 13,
          creationTimestamp: "2026-10-01T08:00:00Z",
          labels: { "agent-platform.ai/owner": "sub-1" },
        } as unknown as KubeObject["metadata"],
        spec: {
          image: "agent:2",
          name: "Doc helper",
          resources: { limits: { cpu: "1500m", memory: "6Gi" } },
          backend: { type: "vm" },
        },
      }),
      rowsOf({
        metadata: {
          name: "agent-def",
          uid: "3c1c8a41-2d6f-4a1e-9b1e-1f5e2f9a7c33",
          generation: 1,
          creationTimestamp: "2026-11-30T10:00:00Z",
          labels: { "agent-platform.ai/owner": "sub-1" },
        } as unknown as KubeObject["metadata"],
      }),
    ]);
    await cache.snapshot();
    expect(observed.slice(1)).toEqual([
      { kind: "update", id: "agent-abc" },
      { kind: "add", id: "agent-def" },
    ]);
    setFleet([]);
    await cache.snapshot();
    expect(observed.slice(3)).toEqual([
      { kind: "delete", id: "agent-abc" },
      { kind: "delete", id: "agent-def" },
    ]);
  });

  // TEST_SCENARIO: A targeted read after a notification is the prompt path, and a waiter polls it for the version it waits on. Neither may turn one read into one hint per poll.
  it("announces a live re-read once, however often it is read", async () => {
    const { cache, observed } = await world();
    await cache.snapshot();
    await cache.awaitObserved("agent-abc", "12");
    await cache.awaitObserved("agent-abc", "12");
    await cache.get("agent-abc");
    expect(observed).toEqual([{ kind: "add", id: "agent-abc" }]);
  });
});
