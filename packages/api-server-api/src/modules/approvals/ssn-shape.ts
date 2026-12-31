import type { SensitiveSpan } from "./sensitive-data.js";

const SSN_FORMATTED =
  /(?<![\w-])(?!000|666|9)\d{3}[- ](?!00)\d{2}[- ](?!0000)\d{4}(?![\w-])/g;
const SSN_BARE =
  /(?<![\w-])(?!000|666|9)\d{3}(?!00)\d{2}(?!0000)\d{4}(?![\w-])/g;
const SSN_KEYWORD = /\b(?:ssn|social\s+security)\b/i;
const KEYWORD_WINDOW = 40;

// UNIT_BOUNDARY_DESCRIPTION: the United States social security numbers of a text, found by shape. A number written as three, two and four digits, with a dash or one space between the groups, is a find. A run of nine digits is a find only when `ssn` or `social security` stands in the 40 characters before it, since nine digits alone are often an id. An area of 000, 666 or 900 to 999, a group of 00 and a serial of 0000 are never issued, so they are not a find.
export function ssnSpans(text: string): SensitiveSpan[] {
  const spans: SensitiveSpan[] = [];
  for (const match of text.matchAll(SSN_FORMATTED))
    spans.push({
      kind: "ssn",
      start: match.index,
      end: match.index + match[0].length,
    });
  for (const match of text.matchAll(SSN_BARE)) {
    const window = text.slice(
      Math.max(0, match.index - KEYWORD_WINDOW),
      match.index,
    );
    if (SSN_KEYWORD.test(window))
      spans.push({
        kind: "ssn",
        start: match.index,
        end: match.index + match[0].length,
      });
  }
  return spans;
}
