import { describe, expect, it } from "vitest";

import { clampToDateTime64 } from "../../core/clickhouse-time-bound.js";

/**
 * TEST_OVERVIEW: a bound the API accepts must reach the store as a value its
 * DateTime64(9) column can hold, so the store parses it and answers instead of
 * refusing the query.
 */

describe("clampToDateTime64", () => {
  it("leaves a bound the column can hold exactly as it was given", () => {
    expect(clampToDateTime64("2026-09-16T12:00:00.100Z")).toBe(
      "2026-09-16T12:00:00.100Z",
    );
  });

  // TEST_SCENARIO: the API accepts any ISO datetime, and a year-9999 bound is past the column's end, where the store's parse throws. As an upper bound it must admit every record.
  it("brings a bound past the column's end inside it", () => {
    expect(clampToDateTime64("9999-12-31T00:00:00Z")).toBe(
      "2262-04-10T00:00:00.000Z",
    );
  });

  // TEST_SCENARIO: the same API accepts a bound before the column's start, where the parse also throws. As an upper bound it must admit no record.
  it("brings a bound before the column's start inside it", () => {
    expect(clampToDateTime64("1000-01-01T00:00:00Z")).toBe(
      "1900-01-02T00:00:00.000Z",
    );
  });
});
