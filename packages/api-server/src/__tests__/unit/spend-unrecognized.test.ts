// TEST_OVERVIEW: a call on a path the gateway does not recognize is metered, and nothing about the reply may be invented for it: an answer that is not text is not counted as tokens, so its cost is an estimate rather than a made-up number the owner would be charged for.
import { describe, expect, it } from "vitest";
import {
  measureCall,
  type CallRecord,
} from "../../modules/spend/domain/call.js";
import type { PriceBook } from "../../modules/spend/domain/prices.js";

const book: PriceBook = { operatorPrices: [], anthropicTable: [], lists: [] };

function record(over: Partial<CallRecord>): CallRecord {
  return {
    callId: "1-worker-1",
    agentId: "agent-1",
    payer: "agent-1",
    connectionId: "conn-1",
    providers: ["anthropic"],
    sessionId: null,
    harness: null,
    routerCallId: null,
    path: "/v1/images/generations",
    dialect: "unrecognized",
    model: null,
    modelGroup: null,
    replay: false,
    usage: {},
    status: 200,
    replyBytes: 3_000_000,
    complete: true,
    proxyCost: {
      cost: null,
      original: null,
      discount: null,
      margin: null,
      body: null,
    },
    final: true,
    refusedByGate: false,
    startedAt: new Date("2026-12-04T10:00:00Z"),
    durationMs: 900,
    ...over,
  };
}

describe("a call on an unrecognized path", () => {
  // TEST_SCENARIO: the reply is a picture, and its bytes are not tokens of an answer. Counting them would charge the owner a million tokens for one image.
  it("does not count a reply's bytes as output tokens", () => {
    const measured = measureCall(record({}), book);
    if (measured.kind !== "measured") throw new Error(measured.kind);
    expect(measured.amounts.outputTokens).toBe(0);
    expect(measured.estimateReasons).toContain("usage-missing");
  });

  // TEST_SCENARIO: a text answer on an unrecognized path that reports its usage is counted from that usage, as any other call is.
  it("counts the usage an answer reports", () => {
    const measured = measureCall(
      record({ usage: { inputTokens: 10, outputTokens: 20 }, replyBytes: 300 }),
      book,
    );
    if (measured.kind !== "measured") throw new Error(measured.kind);
    expect(measured.amounts.outputTokens).toBe(20);
    expect(measured.amounts.uncachedInputTokens).toBe(10);
  });
});
