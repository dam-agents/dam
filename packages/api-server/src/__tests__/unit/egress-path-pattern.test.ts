// TEST_OVERVIEW: how a rule's path pattern matches a request path, as the gate's lookup reads it: `*` stands for any run of characters and every other character, `%` and `_` among them, stands for itself; and when an allow and a deny of the same method and path both match, the deny decides.
import { describe, expect, it } from "vitest";

import {
  coversEveryRequestOf,
  mayMatchOneRequest,
  patternCoversEveryPath,
  ranksBefore,
} from "../../modules/egress-rules/domain/gate-order.js";
import { ruleSpeaksFor } from "../../modules/egress-rules/domain/rule-speaks-for.js";

const request = {
  host: "api.github.com",
  port: 443,
  tls: true,
  method: "GET",
  path: "/repos/o/r_name",
};

describe("ruleSpeaksFor reads a path pattern", () => {
  // TEST_SCENARIO: an exact pattern for a path with an underscore covers that path and no other, where an underscore read as one character would cover a sibling name too.
  it("keeps `_` and `%` literal", () => {
    const rule = {
      host: "api.github.com",
      method: "GET",
      pathPattern: "/repos/o/r_name",
    };
    expect(ruleSpeaksFor(rule, request)).toBe(true);
    expect(ruleSpeaksFor(rule, { ...request, path: "/repos/o/rxname" })).toBe(
      false,
    );
    const percent = { ...rule, pathPattern: "/repos/o/r%2Fname" };
    expect(
      ruleSpeaksFor(percent, { ...request, path: "/repos/o/r%2Fname" }),
    ).toBe(true);
    expect(
      ruleSpeaksFor(percent, { ...request, path: "/repos/o/rX2Fname" }),
    ).toBe(false);
  });

  it("still reads `*` as any run of characters", () => {
    const rule = {
      host: "api.github.com",
      method: "GET",
      pathPattern: "/repos/*",
    };
    expect(ruleSpeaksFor(rule, request)).toBe(true);
    expect(ruleSpeaksFor(rule, { ...request, path: "/user/o" })).toBe(false);
  });
});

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
