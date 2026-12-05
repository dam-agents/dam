// TEST_OVERVIEW: a held request reads its approval again when its wait starts, when the approval's channel says something and on a poll every fifteen seconds. A read that fails leaves the wait going: the next poll reads the approval again, and the verdict or the deadline still answers the waiter.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitForVerdict } from "../../modules/approvals/services/held-verdict.js";
import type { PendingApprovalRow } from "../../modules/approvals/domain/types.js";
import {
  makeFakeApprovalsBus,
  makeFakeApprovalsRepo,
} from "../helpers/approvals-fakes.js";

const HOLD_SECONDS = 30;
const POLL_MS = 15_000;

function pendingRow(id: string, expiresAt: Date): PendingApprovalRow {
  return {
    id,
    type: "web_search",
    agentId: "agent-1",
    ownerSub: "owner-1",
    sessionId: null,
    payload: { kind: "web_search", query: "weather", key: "query:k" },
    createdAt: new Date(),
    expiresAt,
    resolvedAt: null,
    verdict: null,
    decidedBy: null,
    status: "pending",
    deliveredAt: null,
  };
}

describe("a held wait whose approval read fails", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // TEST_SCENARIO: the read on the first check fails, as a blip while the request waits. Nothing rejects unhandled, the poll reads the approval again, and the verdict that comes later still answers the waiter with allow instead of the deadline's deny.
  it("keeps waiting through a failed read and settles on the verdict", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    const repo = makeFakeApprovalsRepo();
    const bus = makeFakeApprovalsBus();
    const expiresAt = new Date(Date.now() + HOLD_SECONDS * 1000);
    repo.setInitial(pendingRow("hold-1", expiresAt));
    let reads = 0;
    const flakyRepo = {
      ...repo.repo,
      getPending: async (id: string) => {
        reads++;
        if (reads === 1) throw new Error("connection reset");
        return repo.repo.getPending(id);
      },
    };
    const wait = waitForVerdict(
      { repo: flakyRepo, bus: bus.bus, holdSeconds: HOLD_SECONDS },
      "hold-1",
    );

    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(reads).toBe(2);

    repo.resolve("hold-1", "allow");
    bus.fire("approval:hold-1", "");
    expect(await wait).toEqual({
      verdict: "allow",
      reason: "hold-resolved",
      singleUse: false,
    });

    vi.useRealTimers();
    await new Promise((resolve) => setImmediate(resolve));
    process.off("unhandledRejection", onUnhandled);
    expect(unhandled).toEqual([]);
  });

  // TEST_SCENARIO: the verdict arrives while the request waits and its notification is missed. The deadline's own read of the approval returns the resolved row and every later read fails, so the deadline settles from the row it holds instead of reading again.
  it("settles with the verdict the deadline itself reads", async () => {
    const repo = makeFakeApprovalsRepo();
    const bus = makeFakeApprovalsBus();
    const expiresAt = new Date(Date.now() + 20_000);
    repo.setInitial(pendingRow("hold-2", expiresAt));
    let readsFail = false;
    const flakyRepo = {
      ...repo.repo,
      getPending: async (id: string) => {
        if (readsFail) throw new Error("connection reset");
        const row = await repo.repo.getPending(id);
        if (row?.status === "resolved") readsFail = true;
        return row;
      },
    };
    const wait = waitForVerdict(
      { repo: flakyRepo, bus: bus.bus, holdSeconds: HOLD_SECONDS },
      "hold-2",
      { expiresAt },
    );

    await vi.advanceTimersByTimeAsync(POLL_MS);
    repo.resolve("hold-2", "allow");
    await vi.advanceTimersByTimeAsync(5_000);

    expect(await wait).toEqual({
      verdict: "allow",
      reason: "hold-resolved",
      singleUse: false,
    });
    expect(readsFail).toBe(true);
  });

  // TEST_SCENARIO: an allow once arrives while the request waits and its notification is missed. The deadline settles from the row it read, and that verdict still says it was one use, so only one waiter may send its request.
  it("keeps an allow once single-use when the deadline settles it", async () => {
    const repo = makeFakeApprovalsRepo();
    const bus = makeFakeApprovalsBus();
    const expiresAt = new Date(Date.now() + 20_000);
    repo.setInitial(pendingRow("hold-3", expiresAt));
    const wait = waitForVerdict(
      { repo: repo.repo, bus: bus.bus, holdSeconds: HOLD_SECONDS },
      "hold-3",
      { expiresAt },
    );

    await vi.advanceTimersByTimeAsync(POLL_MS);
    repo.resolve("hold-3", "allow_once");
    await vi.advanceTimersByTimeAsync(5_000);

    expect(await wait).toEqual({
      verdict: "allow",
      reason: "hold-resolved",
      singleUse: true,
    });
  });
});
