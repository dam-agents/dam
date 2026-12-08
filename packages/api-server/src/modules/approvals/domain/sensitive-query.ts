import {
  type FlaggedQuery,
  SENSITIVE_DATA_KINDS,
  type SensitiveDataKind,
  type SensitiveSpan,
} from "api-server-api";

const API_KEY_SHAPES: readonly RegExp[] = [
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bxox[abeprs]-[A-Za-z0-9-]{10,}/g,
  /\bsk-ant-[A-Za-z0-9_-]{20,}/g,
  /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/g,
  /\b[spr]k_(?:live|test)_[0-9A-Za-z]{16,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  /\bhf_[A-Za-z0-9]{30,}\b/g,
  /\btvly-[A-Za-z0-9-]{20,}/g,
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g,
];

const EMAIL =
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![A-Za-z0-9-])(?!:\S)/g;
const PRIVATE_KEY =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----)?/g;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g;
const ASSIGNED =
  /\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\s*=\s*["']?[^\s"']{6,}/gi;
const LABELLED =
  /\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\s*:\s*["']?([^\s"']{8,})/gi;
const CARD = /(?<![\d-])\d(?:[ -]?\d){12,18}(?![\d-])/g;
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

// UNIT_BOUNDARY_DESCRIPTION: the places in a web search's query that look like personal data or a secret, found by shape alone: an email address, but not the user and host of an SSH address such as `git@github.com:org/repo`, a phone number written with a country code or in the North American form, a payment card number that passes its checksum, a bank account number (IBAN) that passes its checksum, a provider key with a known prefix, a JSON web token or a bearer token, a private key block, and a value assigned to a name such as `password`. It does not flag a string only because it looks random, so a commit id or a hash passes. Where two finds overlap, the one that starts first stays, then the longer one.
export function findSensitiveSpans(text: string): SensitiveSpan[] {
  return withoutOverlap([
    ...spansOf(text, "private_key", PRIVATE_KEY),
    ...spansOf(text, "token", JWT),
    ...spansOf(text, "token", BEARER),
    ...API_KEY_SHAPES.flatMap((shape) => spansOf(text, "api_key", shape)),
    ...spansOf(text, "password", ASSIGNED),
    ...spansOf(text, "password", LABELLED, (match) =>
      hasLetterAndDigit(match[1] ?? "") ? match[0].length : null,
    ),
    ...spansOf(text, "email", EMAIL),
    ...spansOf(text, "iban", IBAN, (match) => ibanEnd(match[0])),
    ...spansOf(text, "payment_card", CARD, (match) =>
      passesLuhn(digitsOf(match[0])) ? match[0].length : null,
    ),
    ...spansOf(text, "phone", PHONE_INTERNATIONAL, (match) => {
      const digits = digitsOf(match[0]).length;
      return digits >= 8 && digits <= 15 ? match[0].length : null;
    }),
    ...spansOf(text, "phone", PHONE_NATIONAL),
  ]);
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
