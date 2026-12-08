import {
  type FlaggedQuery,
  SENSITIVE_DATA_KINDS,
  sensitiveKindName,
  type SensitiveDataKind,
  type SensitiveSpan,
} from "api-server-api";

export const MAX_CHECKED_QUERY_LENGTH = 4000;

const API_KEY_SHAPES: readonly RegExp[] = [
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/g,
  /\bsk-ant-[A-Za-z0-9_-]{20,}/g,
  /\b[spr]k_(?:live|test)_[0-9A-Za-z]{16,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  /\bhf_[A-Za-z0-9]{30,}\b/g,
  /\btvly-[A-Za-z0-9-]{20,}/g,
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g,
];
const SK_KEY = /\bsk-(?:proj-|svcacct-)?([A-Za-z0-9_-]{20,})/g;

const EMAIL =
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const REMOTE_PATH = /^:(?:\S*\/\S*|\S+\.git\b)/;
const PRIVATE_KEY =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----)?/g;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g;
const NAMED_SECRET =
  /(?<![A-Za-z0-9])[A-Za-z0-9_-]*(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?key|token)["']?\s*[=:]\s*["']?([^\s"',;]{6,})/gi;
const DIGIT_RUN = /(?<![\d-])\d+(?:[ -]\d+)*(?![\d-])/g;
const CARD_LENGTHS = [16, 15] as const;
const IBAN =
  /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?(?![A-Za-z0-9])/g;
const PHONE_INTERNATIONAL = /(?<![\w+])\+\d[\d ().-]{6,18}\d(?!\d)/g;
const PHONE_NATIONAL =
  /(?<![\w.-])(?:\(\d{3}\) ?|\d{3}[-.])\d{3}[-.]\d{4}(?![\w-])/g;

function digitsOf(text: string): string {
  return text.replace(/\D/g, "");
}

function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let digit = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

function hasCardIssuer(digits: string): boolean {
  if (digits.length === 15) return /^3[47]/.test(digits);
  const six = Number(digits.slice(0, 6));
  return (
    digits.startsWith("4") ||
    /^5[1-5]/.test(digits) ||
    (six >= 222100 && six <= 272099) ||
    /^6(?:011|5)/.test(digits)
  );
}

// UNIT_BOUNDARY_DESCRIPTION: the payment card numbers in a text. A card number rarely stands alone: a security code, an expiry or an order number often follows or leads it. So each run of digit groups is searched for a part that starts and ends at a group's edge, has a card's length, starts with a card issuer's digits and passes the checksum. The issuer digits keep a run of years or an id that passes the checksum by chance from counting as a card.
function cardSpans(text: string): SensitiveSpan[] {
  const spans: SensitiveSpan[] = [];
  for (const run of text.matchAll(DIGIT_RUN)) {
    const groups = [...run[0].matchAll(/\d+/g)].map((group) => ({
      start: run.index + group.index,
      end: run.index + group.index + group[0].length,
    }));
    let from = 0;
    while (from < groups.length) {
      const found = cardFrom(text, groups, from);
      if (found === null) {
        from += 1;
        continue;
      }
      spans.push({
        kind: "payment_card",
        start: groups[from]!.start,
        end: groups[found]!.end,
      });
      from = found + 1;
    }
  }
  return spans;
}

function cardFrom(
  text: string,
  groups: readonly { start: number; end: number }[],
  from: number,
): number | null {
  let digits = "";
  for (let to = from; to < groups.length; to += 1) {
    digits += text.slice(groups[to]!.start, groups[to]!.end);
    if (digits.length > CARD_LENGTHS[0]) return null;
    if (
      CARD_LENGTHS.some((length) => length === digits.length) &&
      hasCardIssuer(digits) &&
      passesLuhn(digits)
    )
      return to;
  }
  return null;
}

function isIban(compact: string): boolean {
  if (compact.length < 15 || compact.length > 34) return false;
  const moved = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const char of moved) {
    const value = char >= "A" ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of value)
      remainder = (remainder * 10 + (digit.charCodeAt(0) - 48)) % 97;
  }
  return remainder === 1;
}

function ibanEnd(match: string): number | null {
  let end = match.length;
  while (end >= 15) {
    if (isIban(match.slice(0, end).replaceAll(" ", ""))) return end;
    const cut = match.lastIndexOf(" ", end - 1);
    if (cut < 0) return null;
    end = cut;
  }
  return null;
}

function hasLetterAndDigit(value: string): boolean {
  return /[A-Za-z]/.test(value) && /\d/.test(value);
}

function looksGenerated(value: string): boolean {
  return /\d/.test(value) && /[A-Z]/.test(value) && /[a-z]/.test(value);
}

function spansOf(
  text: string,
  kind: SensitiveDataKind,
  shape: RegExp,
  endOf: (match: RegExpExecArray) => number | null = (match) => match[0].length,
): SensitiveSpan[] {
  const spans: SensitiveSpan[] = [];
  for (const match of text.matchAll(shape)) {
    const length = endOf(match);
    if (length !== null)
      spans.push({ kind, start: match.index, end: match.index + length });
  }
  return spans;
}

function withoutOverlap(spans: readonly SensitiveSpan[]): SensitiveSpan[] {
  const kept: SensitiveSpan[] = [];
  for (const span of [...spans].sort(
    (a, b) => a.start - b.start || b.end - a.end,
  )) {
    const last = kept.at(-1);
    if (!last || span.start >= last.end) kept.push(span);
  }
  return kept;
}

// UNIT_BOUNDARY_DESCRIPTION: the places in a web search's query that look like personal data or a secret, found by shape alone: an email address, but not the user and host of a remote path such as `git@github.com:org/repo`; a phone number written with a country code or in the North American form; a payment card number; a bank account number (IBAN) that passes its checksum; a provider key with a known prefix; a JSON web token or a bearer token; a private key block; and a value with a letter and a digit that is assigned to a name that ends in `password`, `secret`, `token` or `key`, as a line of an env file or a JSON document has it. It does not flag a string only because it looks random, so a commit id or a hash passes, and a password of letters only is missed. Where two finds overlap, the one that starts first stays, then the longer one. The text is at most `MAX_CHECKED_QUERY_LENGTH` characters: some shapes cost time that grows with the square of the text's length, so a caller refuses a longer query before it comes here.
export function findSensitiveSpans(text: string): SensitiveSpan[] {
  if (text.length > MAX_CHECKED_QUERY_LENGTH)
    throw new RangeError("the query is too long to check");
  return withoutOverlap([
    ...spansOf(text, "private_key", PRIVATE_KEY),
    ...spansOf(text, "token", JWT),
    ...spansOf(text, "token", BEARER),
    ...API_KEY_SHAPES.flatMap((shape) => spansOf(text, "api_key", shape)),
    ...spansOf(text, "api_key", SK_KEY, (match) =>
      looksGenerated(match[1] ?? "") ? match[0].length : null,
    ),
    ...spansOf(text, "password", NAMED_SECRET, (match) =>
      hasLetterAndDigit(match[1] ?? "") ? match[0].length : null,
    ),
    ...spansOf(text, "email", EMAIL, (match) =>
      REMOTE_PATH.test(text.slice(match.index + match[0].length))
        ? null
        : match[0].length,
    ),
    ...spansOf(text, "iban", IBAN, (match) => ibanEnd(match[0])),
    ...cardSpans(text),
    ...spansOf(text, "phone", PHONE_INTERNATIONAL, (match) => {
      const digits = digitsOf(match[0]).length;
      return digits >= 8 && digits <= 15 ? match[0].length : null;
    }),
    ...spansOf(text, "phone", PHONE_NATIONAL),
  ]);
}

// UNIT_BOUNDARY_DESCRIPTION: a query as a third party may see it before the owner answered, such as on a Slack card: each found text is replaced by its kind in brackets, so the card says what the query asks without holding the data.
export function maskedQuery(
  query: string,
  spans: readonly SensitiveSpan[],
): string {
  let masked = "";
  let at = 0;
  for (const span of spans) {
    if (span.start < at || span.end > query.length) continue;
    masked += `${query.slice(at, span.start)}[${sensitiveKindName(span.kind)}]`;
    at = span.end;
  }
  return masked + query.slice(at);
}

// UNIT_BOUNDARY_DESCRIPTION: what an approval records of the finds in a query: every kind found in the whole query, and the spans that lie in the first `shownLength` characters, which is the part the approval shows, each cut at that length. Null when nothing was found.
export function flaggedQueryOf(
  spans: readonly SensitiveSpan[],
  shownLength: number,
): FlaggedQuery | null {
  if (spans.length === 0) return null;
  const found = new Set(spans.map((span) => span.kind));
  return {
    kinds: SENSITIVE_DATA_KINDS.filter((kind) => found.has(kind)),
    spans: withoutOverlap(spans)
      .filter((span) => span.start < shownLength)
      .map((span) => ({ ...span, end: Math.min(span.end, shownLength) })),
  };
}
