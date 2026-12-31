import type { SensitiveSpan } from "./sensitive-data.js";

const NAME_CHARS = "[A-Za-z0-9_-]";
const MAX_NAME_PREFIX = 64;
const JWT_START = /\beyJ/g;
const JWT_FROM_START =
  /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/y;
const JWT_SEGMENT = /[A-Za-z0-9_-]*/y;
const PRIVATE_KEY_BEGIN = "-----BEGIN [A-Z ]*PRIVATE KEY-----";
const PRIVATE_KEY_END = "-----END [A-Z ]*PRIVATE KEY-----";

// UNIT_BOUNDARY_DESCRIPTION: the named secret shape with a name prefix of at most 64 characters. The default shape lets the prefix run to the end of a long word, and a text of dashes or underscores makes every position a new start, so its time grows with the square of the text. The lookbehind of the default shape is dropped: a find still starts at the first character of the name, and when the name is longer than 64 characters it starts 64 characters before the keyword, so a long name never hides its value.
export const NAMED_SECRET_LINEAR = new RegExp(
  `${NAME_CHARS}{0,${MAX_NAME_PREFIX}}(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?key|token)["']?\\s*[=:]\\s*["']?([^\\s"',;]{6,})`,
  "gi",
);

// UNIT_BOUNDARY_DESCRIPTION: the private key blocks of a text, found in one forward pass with the same result as the default shape. A BEGIN line with no END line after it is a find of its own. The default shape searches the rest of the text for an END line after every such BEGIN line, which costs time that grows with the square of the text. Here a failed search is remembered, since it fails the same way for every later BEGIN line.
export function privateKeySpans(text: string): SensitiveSpan[] {
  const begin = new RegExp(PRIVATE_KEY_BEGIN, "g");
  const end = new RegExp(PRIVATE_KEY_END, "g");
  const spans: SensitiveSpan[] = [];
  let endExists = true;
  for (let found = begin.exec(text); found; found = begin.exec(text)) {
    let stop = found.index + found[0].length;
    if (endExists) {
      end.lastIndex = stop;
      const closing = end.exec(text);
      if (closing) {
        stop = closing.index + closing[0].length;
        begin.lastIndex = stop;
      } else endExists = false;
    }
    spans.push({ kind: "private_key", start: found.index, end: stop });
  }
  return spans;
}

// UNIT_BOUNDARY_DESCRIPTION: the JSON web tokens of a text, with the same result as the default shape. A start inside a run of letters, digits, dashes and underscores fails or succeeds with the end of that run, so after a failed start the other starts in the same run are skipped. The default shape scans to the end of the run from every start, which costs time that grows with the square of the text when a run holds many `eyJ` after dashes.
export function jwtSpans(text: string): SensitiveSpan[] {
  const spans: SensitiveSpan[] = [];
  let skipUntil = 0;
  for (const start of text.matchAll(JWT_START)) {
    if (start.index < skipUntil) continue;
    JWT_FROM_START.lastIndex = start.index;
    const found = JWT_FROM_START.exec(text);
    if (found) {
      skipUntil = start.index + found[0].length;
      spans.push({ kind: "token", start: start.index, end: skipUntil });
    } else {
      JWT_SEGMENT.lastIndex = start.index;
      JWT_SEGMENT.exec(text);
      skipUntil = JWT_SEGMENT.lastIndex;
    }
  }
  return spans;
}
