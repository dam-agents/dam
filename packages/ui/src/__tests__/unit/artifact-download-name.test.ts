// TEST_OVERVIEW: A relayed artifact download names the file the way the response's Content-Disposition says — the RFC 5987 `filename*` form when the header carries one, so a Czech or emoji file name lands on disk as itself and not as the ASCII fallback.
import { describe, expect, it } from "vitest";

import { remainingUnit } from "../../modules/artifacts/lib/format.js";
import { filenameFromDisposition } from "../../modules/artifacts/lib/transfer.js";

describe("filenameFromDisposition", () => {
  // TEST_SCENARIO: the api-server answers with an ASCII fallback plus `filename*`; the browser saving the blob must use the real name.
  it("prefers the UTF-8 form over the ASCII fallback", () => {
    expect(
      filenameFromDisposition(
        `attachment; filename="qa-qft weird _.exe"; filename*=UTF-8''qa-qft%20weird%20%C5%BE.exe`,
      ),
    ).toBe("qa-qft weird ž.exe");
    expect(
      filenameFromDisposition(
        `attachment; filename="graf _.png"; filename*=UTF-8''graf%20%F0%9F%8E%A8.png`,
      ),
    ).toBe("graf 🎨.png");
  });

  it("reads the plain form when there is no UTF-8 one", () => {
    expect(
      filenameFromDisposition('attachment; filename="timeline.ndjson"'),
    ).toBe("timeline.ndjson");
    expect(filenameFromDisposition('attachment; filename="a;b.txt"')).toBe(
      "a;b.txt",
    );
    expect(filenameFromDisposition("attachment; filename=a%20b.txt")).toBe(
      "a%20b.txt",
    );
    expect(filenameFromDisposition(null)).toBeNull();
  });
});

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
