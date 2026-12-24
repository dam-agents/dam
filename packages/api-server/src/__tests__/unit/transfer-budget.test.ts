import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { describe, expect, it } from "vitest";
import { createTransferBudget } from "../../core/transfer-budget.js";

const budgetOf = (over = {}) =>
  createTransferBudget({
    bytesPerSecond: 1_000_000,
    maxConcurrent: 2,
    maxPerHolder: 1,
    waitMs: 50,
    ...over,
  });

// TEST_OVERVIEW: File transfers of one replica share one byte rate and a bounded number of places, so together they never cost more than the operator allowed.
describe("transfer budget", () => {
  it("holds transfers that run together to one rate", async () => {
    const budget = budgetOf();
    const transfer = () =>
      pipeline(
        Readable.from(Array.from({ length: 15 }, () => Buffer.alloc(10_000))),
        budget.pace(),
        async (source) => {
          for await (const _ of source);
        },
      );
    const started = performance.now();
    await Promise.all([transfer(), transfer()]);
    expect(performance.now() - started).toBeGreaterThan(250);
  });

  // TEST_SCENARIO: one person fills their share. Their next transfer waits and is refused in time, someone else's starts at once, and a place that is given back goes to who waits for it.
  it("bounds one holder without keeping others out", async () => {
    const budget = budgetOf();
    const ada = await budget.acquire("ada");
    expect(await budget.acquire("ada")).toBeNull();
    expect(await budget.acquire("grace")).not.toBeNull();
    const next = budget.acquire("ada");
    ada!.release();
    expect(await next).not.toBeNull();
  });
});
