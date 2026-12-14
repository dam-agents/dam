import { describe, expect, it } from "vitest";

import { getBrand } from "../../brand.js";
import { apiSpendHelp, rangeLine } from "../../modules/spend/lib/copy.js";
import {
  HOME_PERIODS,
  rangeOfPeriods,
} from "../../modules/spend/lib/spend-period.js";

/**
 * TEST_OVERVIEW: the range that holds every period a place offers, so a figure
 * asked of all of them at once is read once instead of once per tab.
 */

describe("the range of several periods", () => {
  // TEST_SCENARIO: Home's three tabs overlap — today is inside this month — so one range holds them all: from last month's first day to this month's last.
  it("spans Home's tabs from the earliest start to the latest end", () => {
    expect(rangeOfPeriods(HOME_PERIODS, "2026-11-14")).toEqual({
      from: "2026-10-01",
      to: "2026-11-30",
    });
  });

  it("is the period itself when there is one", () => {
    expect(rangeOfPeriods(["last-week"], "2026-11-14")).toEqual({
      from: "2026-11-02",
      to: "2026-11-08",
    });
  });
});

describe("the spend range line", () => {
  // TEST_SCENARIO: this month, measured from 4 Nov, read on 19 Nov (UTC): the line says where it starts and nothing about the end.
  it("names only the start of a range that is still running", () => {
    expect(rangeLine({ from: "2026-11-04", to: "2026-11-19" }, true)).toBe(
      "Since 4 Nov",
    );
  });

  // TEST_SCENARIO: the Today tab is one running day, so it reads "Today so far" instead of a date.
  it("reads Today so far for today alone", () => {
    expect(rangeLine({ from: "2026-11-19", to: "2026-11-19" }, true)).toBe(
      "Today so far",
    );
  });

  // TEST_SCENARIO: a running range that began last year, such as this week across New Year, shows the start's year so it can't be read as this year.
  it("shows the year when the range began in an earlier one", () => {
    expect(rangeLine({ from: "2026-12-28", to: "2027-01-02" }, true)).toBe(
      "Since 28 Dec 2026",
    );
  });

  it("keeps the full dates of a finished range", () => {
    expect(rangeLine({ from: "2026-11-09", to: "2026-11-15" }, false)).toBe(
      "9–15 Nov 2026",
    );
  });
});

describe("the API spend help text", () => {
  // TEST_SCENARIO: a user opens the (i) on Home's API spend card: it says the platform doesn't charge them, what the figure counts, that it is an estimate, and when the day starts in their time.
  it("says the platform doesn't charge, what it counts and when days start", () => {
    const brand = getBrand().name;
    expect(apiSpendHelp("7:00 PM")).toBe(
      `Not charged by ${brand}. Your agents' model calls on paid API keys, at provider prices. ${brand}'s estimate. Days start at 7:00 PM your time.`,
    );
  });
});
