// TEST_OVERVIEW: how a platform search is written to spend. A search runs on the install's search key, not on a Connection, and it is not a model call, so the intake books it on its own: one ledger entry with one web search and one call, at the install's price per search in dollars, under the platform search's own Connection, provider and model names, for the owner of the paying agent. The day counters that the spend limits read move by the same cost, and the call list gets a row. A search whose agent has no owner is not booked.
import { describe, expect, it } from "vitest";
import {
  PLATFORM_SEARCH_CONNECTION,
  PLATFORM_SEARCH_MODEL,
  PLATFORM_SEARCH_PROVIDER,
  type CallAmounts,
  type DayCounter,
  type SpendRow,
} from "../../modules/spend/domain/ledger.js";
import { createSpendIngest } from "../../modules/spend/services/spend-ingest.js";

type IngestDeps = Parameters<typeof createSpendIngest>[0];

function world(options: { owner?: string | null; priceMicros?: number } = {}) {
  const added: { row: SpendRow; delta: CallAmounts }[] = [];
  const callRows: Record<string, unknown>[] = [];
  const counted: { counter: DayCounter; micros: number }[] = [];
  const zero = (amounts: CallAmounts) =>
    Object.fromEntries(
      Object.keys(amounts).map((k) => [k, 0]),
    ) as unknown as CallAmounts;
  const ingest = createSpendIngest({
    priceBook: () => {
      throw new Error("a platform search reads no price book");
    },
    calls: {
      apply: async (_id: string, row: SpendRow, amounts: CallAmounts) => ({
        previousFinal: false,
        row,
        previous: zero(amounts),
      }),
      release: async () => true,
    } as unknown as IngestDeps["calls"],
    ledger: {
      add: async (row: SpendRow, delta: CallAmounts) => {
        added.push({ row, delta });
      },
      putCall: async (row: Record<string, unknown>) => {
        callRows.push(row);
      },
      total: async () => 0,
    } as unknown as IngestDeps["ledger"],
    counters: {
      addIfPresent: async (counter: DayCounter, micros: number) => {
        counted.push({ counter, micros });
        return true;
      },
    } as unknown as IngestDeps["counters"],
    owners: {
      ownerOf: async () =>
        options.owner === undefined ? "user-1" : options.owner,
    },
    payers: {
      payerOf: async () => {
        throw new Error("a platform search names its payer");
      },
    },
    sessions: { has: async () => true },
    metrics: {} as IngestDeps["metrics"],
    prices: { requestRead: () => {} },
    platformSearchMicros: options.priceMicros ?? 8_000,
  });
  const search = () =>
    ingest.recordPlatformSearch({
      searchId: "search-1",
      agentId: "sub-agent-1",
      payer: "agent-1",
      sessionId: "session-1",
      at: new Date("2026-12-01T10:00:00Z"),
    });
  return { search, added, callRows, counted };
}

describe("a platform search in spend", () => {
  // TEST_SCENARIO: one answered search is one ledger entry: one web search and one call, no tokens, at the install's price, in dollars, booked to the paying agent and its owner with the searching agent and its Session kept, under names no Connection, provider or model has.
  it("books one search at the install's price", async () => {
    const w = world();
    await w.search();

    expect(w.added).toHaveLength(1);
    expect(w.added[0]!.row).toEqual({
      day: "2026-12-01",
      payer: "agent-1",
      ownerSub: "user-1",
      connectionId: PLATFORM_SEARCH_CONNECTION,
      model: PLATFORM_SEARCH_MODEL,
      sessionId: "session-1",
      callingAgentId: "sub-agent-1",
      provider: PLATFORM_SEARCH_PROVIDER,
      unit: "usd",
    });
    expect(w.added[0]!.delta).toMatchObject({
      costMicros: 8_000,
      webSearches: 1,
      calls: 1,
      uncachedInputTokens: 0,
      outputTokens: 0,
      estimatedCalls: 0,
      awaitingCalls: 0,
    });
  });

  // TEST_SCENARIO: the spend limits read day counters, not the ledger, so the counters of the agent and of its owner move by the search's cost, and the call list gets the search as a row with its web search count.
  it("moves the day counters and writes the call row", async () => {
    const w = world();
    await w.search();

    expect(w.counted.length).toBeGreaterThan(0);
    expect(w.counted.every((c) => c.micros === 8_000)).toBe(true);
    expect(w.counted.map((c) => c.counter.scope)).toEqual(
      expect.arrayContaining(["agent", "owner"]),
    );
    expect(w.callRows).toEqual([
      expect.objectContaining({
        callId: "search-1",
        connectionId: PLATFORM_SEARCH_CONNECTION,
        model: PLATFORM_SEARCH_MODEL,
        webSearches: 1,
        costMicros: 8_000,
        estimated: false,
      }),
    ]);
  });

  // TEST_SCENARIO: an operator who sets the price to 0 still wants the count: the search is booked with no cost, and no counter moves.
  it("books a search at price 0 with its count and no cost", async () => {
    const w = world({ priceMicros: 0 });
    await w.search();

    expect(w.added[0]!.delta).toMatchObject({ costMicros: 0, webSearches: 1 });
    expect(w.counted).toEqual([]);
  });

  // TEST_SCENARIO: an agent removed while its search ran has no owner to book to. The entry is dropped, as a model call's record is.
  it("books nothing for an agent with no owner", async () => {
    const w = world({ owner: null });
    await w.search();

    expect(w.added).toEqual([]);
    expect(w.callRows).toEqual([]);
  });
});
