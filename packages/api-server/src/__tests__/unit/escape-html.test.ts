import { describe, expect, it } from "vitest";

import { escapeHtml } from "../../core/escape-html.js";

describe("escapeHtml", () => {
  it("escapes the five characters HTML gives a meaning to", () => {
    expect(escapeHtml(`<a href="x">Tom & 'Jerry'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;",
    );
  });

  // TEST_SCENARIO: a long string is escaped in pieces; a character on either side of a piece's edge, or a character of two UTF-16 units split by it, comes out the same as in one pass.
  it("escapes a long string the same as a short one, across every piece's edge", () => {
    const unit = `ab"&<>'😀`;
    const long = unit.repeat(40_000);
    const expected = `ab&quot;&amp;&lt;&gt;&#39;😀`.repeat(40_000);
    expect(escapeHtml(long)).toBe(expected);
    expect(escapeHtml(`x${long}`)).toBe(`x${expected}`);
  });
});
