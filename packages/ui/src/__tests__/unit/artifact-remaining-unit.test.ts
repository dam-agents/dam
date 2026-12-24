// TEST_OVERVIEW: The chip of a link that expires says how long it is left open, and never less than that.
import { describe, expect, it } from "vitest";

import { remainingUnit } from "../../modules/artifacts/lib/format.js";

describe("remainingUnit", () => {
  // TEST_SCENARIO: the chip right after a 7-day expiration is set, a moment under seven days left, reads 7d; a day and a minute reads 2d, so the chip never claims less time than is left.
  it("rounds the largest unit up", () => {
    const MINUTE = 60_000;
    const HOUR = 60 * MINUTE;
    const DAY = 24 * HOUR;
    expect(remainingUnit(7 * DAY - 1000)).toBe("7d");
    expect(remainingUnit(DAY + MINUTE)).toBe("2d");
    expect(remainingUnit(DAY)).toBe("1d");
    expect(remainingUnit(90 * MINUTE)).toBe("2h");
    expect(remainingUnit(5 * MINUTE)).toBe("5m");
    expect(remainingUnit(10_000)).toBe("1m");
  });
});
