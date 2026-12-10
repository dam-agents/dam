// TEST_OVERVIEW: how a rule's path pattern matches a request path, as the gate's lookup reads it: `*` stands for any run of characters and every other character, `%` and `_` among them, stands for itself; and when an allow and a deny of the same method and path both match, the deny decides.
import { describe, expect, it } from "vitest";

import {
  coversEveryRequestOf,
  mayMatchOneRequest,
  patternCoversEveryPath,
  ranksBefore,
} from "../../modules/egress-rules/domain/gate-order.js";

describe("gate order reads a path pattern", () => {
  it("covers every path through asterisks alone", () => {
    for (const pattern of ["*", "/*", "**", "*/*"]) {
      expect(patternCoversEveryPath(pattern), pattern).toBe(true);
    }
    for (const pattern of [
      "/",
      "*/",
      "/*/",
      "/**/",
      "*//*",
      "/api/*",
      "/_*",
      "/%*",
    ]) {
      expect(patternCoversEveryPath(pattern), pattern).toBe(false);
    }
  });

  // TEST_SCENARIO: a wider rule with literal text and one trailing asterisk covers the requests of the narrower one, and an underscore in its text is text: it covers `/a_b/c` and not `/axb/c`.
  it("compares literal text, not LIKE's wildcards", () => {
    expect(
      coversEveryRequestOf(
        { method: "*", pathPattern: "/a_b*" },
        { method: "*", pathPattern: "/a_b/c" },
      ),
    ).toBe(true);
    expect(
      coversEveryRequestOf(
        { method: "*", pathPattern: "/a_b*" },
        { method: "*", pathPattern: "/axb/c" },
      ),
    ).toBe(false);
  });

  // TEST_SCENARIO: two rules with no asterisk cover the same requests only when their text is equal, so an allow for `/repos/o/r_name` does not overlap a rule for `/repos/o/rXname`.
  it("does not let an underscore stretch a literal prefix", () => {
    expect(
      mayMatchOneRequest(
        { method: "GET", pathPattern: "/repos/o/r_name" },
        { method: "GET", pathPattern: "/repos/o/rxname" },
      ),
    ).toBe(false);
  });

  // TEST_SCENARIO: an allow and a deny that name the same method and path differ only in verdict, so the gate ranks the deny first and the allow cannot precede it.
  it("ranks the deny first when the two tie", () => {
    const allow = { method: "GET", pathPattern: "/repos/*", verdict: "allow" };
    const deny = { method: "GET", pathPattern: "/repos/*", verdict: "deny" };
    expect(ranksBefore(deny, allow)).toBe(true);
    expect(ranksBefore(allow, deny)).toBe(false);
    expect(ranksBefore(allow, { ...deny, pathPattern: "/repos/*/*" })).toBe(
      false,
    );
    expect(ranksBefore(allow, { ...deny, method: "*" })).toBe(true);
  });
});
