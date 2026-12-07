import { describe, expect, it } from "vitest";

import {
  createDisabledMetricsService,
  createMetricsService,
  type MetricsReader,
  type MetricsWindow,
} from "../../modules/metrics/index.js";

function spyReader(): {
  reader: MetricsReader;
  calls: string[][];
  windows: MetricsWindow[];
} {
  const calls: string[][] = [];
  const windows: MetricsWindow[] = [];
  const record = async (agentIds: readonly string[], window: MetricsWindow) => {
    calls.push([...agentIds]);
    windows.push(window);
    return [];
  };
  return {
    calls,
    windows,
    reader: {
      modelsRanBy: (ids, w) => record(ids, w),
      contextPerCall: (ids, w) => record(ids, w),
      telemetryEvents: (ids, w) => record(ids, w),
      sessionResolves: async () => false,
      traceSpans: (ids, w) => record(ids, w),
    },
  };
}

const owned = () => Promise.resolve(["agent-a", "agent-b"]);
const query = { sinceHours: 24, limit: 100 };

describe("metrics ownership gate", () => {
  it("scopes to all owned agents when no agentId is given", async () => {
    const { reader, calls } = spyReader();
    const svc = createMetricsService({
      reader,
      listOwnedAgentIds: owned,
    });
    const overview = await svc.overview(query);
    expect(calls).toEqual([["agent-a", "agent-b"]]);
    expect(overview).toEqual({
      tokenSpendByModel: [],
      tokenSpendByProvider: [],
      runtimeBySession: [],
      contextPerCall: [],
    });
  });

  it("narrows to a single owned agent", async () => {
    const { reader, calls } = spyReader();
    const svc = createMetricsService({
      reader,
      listOwnedAgentIds: owned,
    });
    await svc.overview({ ...query, agentId: "agent-a" });
    expect(calls).toEqual([["agent-a"]]);
  });

  it("returns nothing and never queries for an unowned agent", async () => {
    const { reader, calls } = spyReader();
    const svc = createMetricsService({
      reader,
      listOwnedAgentIds: owned,
    });
    const overview = await svc.overview({
      ...query,
      agentId: "agent-someone-else",
    });
    expect(overview).toEqual({
      tokenSpendByModel: [],
      tokenSpendByProvider: [],
      runtimeBySession: [],
      contextPerCall: [],
    });
    expect(calls).toEqual([]);
  });

  it("passes the session filter through to the reader query", async () => {
    const { reader, windows } = spyReader();
    const svc = createMetricsService({
      reader,
      listOwnedAgentIds: owned,
    });
    await svc.overview({ ...query, sessionId: "sess-1" });
    expect(windows).toEqual([{ hours: 24, sessionId: "sess-1" }]);
  });

  it("returns nothing when the caller owns no agents", async () => {
    const { reader, calls } = spyReader();
    const svc = createMetricsService({
      reader,
      listOwnedAgentIds: () => Promise.resolve([]),
    });
    expect((await svc.overview(query)).contextPerCall).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("disabled service fails closed", async () => {
    const svc = createDisabledMetricsService();
    await expect(svc.overview(query)).rejects.toThrow(/not enabled/);
  });
});
