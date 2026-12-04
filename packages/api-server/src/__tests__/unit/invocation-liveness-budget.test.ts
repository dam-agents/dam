// TEST_OVERVIEW: One liveness sweep can spend its whole tick on target captures,
// TEST_OVERVIEW: 20 s each, so it must stop taking targets once its budget is
// TEST_OVERVIEW: spent and leave the rest to the next occurrence rather than
// TEST_OVERVIEW: run for an hour under one lease.
import { describe, expect, it, vi } from "vitest";

import type {
  InvocationRow,
  InvocationsRepository,
} from "../../modules/invocations/infrastructure/invocations-repository.js";
import { createInvocationLivenessSweep } from "../../modules/invocations/services/invocation-liveness.js";
import { invocationRow } from "../helpers/invocations-repo.js";

function expiredRow(id: string): InvocationRow {
  return invocationRow({
    id,
    startedAt: new Date(),
    ttlMs: 60_000,
    expiresAt: new Date(Date.now() - 60_000),
  });
}

describe("invocation liveness — sweep budget", () => {
  // TEST_SCENARIO: Three expired targets wait to be reaped, each capture at
  // TEST_SCENARIO: the 20 s ceiling. After four minutes of them per iteration,
  // TEST_SCENARIO: the second one ends past the budget; the third must wait for
  // TEST_SCENARIO: the next tick, together with the later phases of this one.
  it("stops reaping once the budget is spent", async () => {
    vi.useFakeTimers();
    const reaped: string[] = [];
    const purged = vi.fn(async () => 0);
    const repo = {
      listExpiredRunning: async () => [
        expiredRow("i1"),
        expiredRow("i2"),
        expiredRow("i3"),
      ],
      failExpired: async () => true,
      listExpiredIdle: async () => [],
      listCancelPending: async () => [],
      listRunning: async () => [],
      listTerminalUnreaped: async () => [],
      clearCancel: async () => {},
    } as unknown as InvocationsRepository;
    const sweep = createInvocationLivenessSweep({
      repo,
      reaper: {
        reap: async (row) => {
          reaped.push(row.id);
          vi.advanceTimersByTime(4 * 60_000);
        },
      },
      reportedReap: { due: async () => true },
      cancel: { settled: async () => true },
      readTargetRestart: async () => null,
      readStartWait: async () => null,
      hasAgent: async () => true,
      readHarnessConfigSupport: async () => null,
      runsScripts: async () => true,
      outputs: { purgeExpired: purged, purgeRoot: async () => {} },
      batchSize: 10,
    });

    await sweep.tick();

    expect(reaped).toEqual(["i1", "i2"]);
    expect(purged).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
