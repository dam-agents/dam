// TEST_OVERVIEW: the three shapes that have a linear-time form: a value assigned to a name such as `password`, a private key block and a JSON web token. A scan with `linear` set finds the same places as the default scan on any text of the length a web search allows, and costs time in line with the length of a text of any size.
import {
  findSensitiveSpans,
  REDACTION_SCAN,
  SENSITIVE_DATA_KINDS,
} from "api-server-api";
import { describe, expect, it } from "vitest";

function generator(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

const PIECES = [
  "the build failed on Tuesday",
  "see https://example.com/runs/12",
  "DB_PASSWORD=hunter2abc",
  "password: Tr0ub4dor3x",
  'config {"api_key": "9f8a7b6c5d4e3f2a"}',
  "export GITHUB_TOKEN=abcdef123456",
  "my_secret = 'abc123def'",
  "x-access-token=abc123def456",
  "token_token=abc123def",
  "-----BEGIN PRIVATE KEY-----",
  "-----BEGIN RSA PRIVATE KEY-----",
  "-----END PRIVATE KEY-----",
  "-----END RSA PRIVATE KEY-----",
  "MIIEowIBAAKCAQEA",
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij12345",
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0",
  "eyJabcdefgh-eyJabcdefgh-eyJabcdefgh",
  "eyJabcdefgh.eyJabcdefgh.abcdefgh-eyJabcdefgh.eyJabcdefgh.abcdefgh",
  "eyJ",
  "Bearer abcdefghijklmnopqrstuvwxyz012345",
  "AKIAIOSFODNN7EXAMPLE",
  "sk-proj-Ab3dEfGh1jKlMn0pQrStUv",
  "415-555-2671",
  "+420 777 123 456",
  "4111 1111 1111 1111",
  "DE89 3704 0044 0532 0130 00",
  "jana@example.com",
  "git@github.com:org/repo.git",
  "ssn 123-45-6789",
  "123 45 6789",
  "------------",
  "____________",
  "a-b_c-d_e",
  "password",
  "token=",
  "secret:",
  "1 1 1 1 1 1",
];
const SEPARATORS = [" ", " ", " ", "\n", "\n", ": ", "=", "-", "_", ""];

function textOf(next: () => number): string {
  let text = "";
  const pieces = 1 + Math.floor(next() * 40);
  for (let i = 0; i < pieces && text.length < 3500; i += 1) {
    text += PIECES[Math.floor(next() * PIECES.length)]!;
    text += SEPARATORS[Math.floor(next() * SEPARATORS.length)]!;
  }
  return text.slice(0, 3999);
}

describe("the linear form of a shape", () => {
  // TEST_SCENARIO: the linear form is a swap and not a new shape. On thousands of texts built from the pieces that hold these shapes, and from text built to break them, the places it finds are the places the default scan finds, for every kind. Only a name of more than 64 characters before a keyword is cut, so a text with a run of 65 letters, digits, dashes and underscores is left out of this comparison and has its own scenario.
  it("finds the same places as the default scan", () => {
    const next = generator(20260101);
    let compared = 0;
    let withFinds = 0;
    for (let i = 0; i < 6000; i += 1) {
      const text = textOf(next);
      if (/[A-Za-z0-9_-]{65}/.test(text)) continue;
      const options = { include: SENSITIVE_DATA_KINDS };
      const expected = findSensitiveSpans(text, options);
      expect(findSensitiveSpans(text, { ...options, linear: true })).toEqual(
        expected,
      );
      compared += 1;
      if (expected.length > 0) withFinds += 1;
    }
    expect(compared).toBeGreaterThan(3000);
    expect(withFinds).toBeGreaterThan(compared * 0.9);
  });

  // TEST_SCENARIO: the redaction profile differs from the default scan of a web search in two ways only: an email address is not a find, and a social security number is. On thousands of generated texts the profile finds what the default scan finds with email taken out and `ssn` put in. When the default scan finds no email and the profile finds no social security number, the two give the same places.
  it("differs from the default scan by email and social security number only", () => {
    const next = generator(20260102);
    let compared = 0;
    let identical = 0;
    let emailsDropped = 0;
    let numbersAdded = 0;
    for (let i = 0; i < 6000; i += 1) {
      const text = textOf(next);
      if (/[A-Za-z0-9_-]{65}/.test(text)) continue;
      const defaultSpans = findSensitiveSpans(text);
      const redactionSpans = findSensitiveSpans(text, REDACTION_SCAN);
      expect(redactionSpans).toEqual(
        findSensitiveSpans(text, {
          include: SENSITIVE_DATA_KINDS,
          exclude: ["email"],
        }),
      );
      expect(redactionSpans.some((span) => span.kind === "email")).toBe(false);
      const hadEmail = defaultSpans.some((span) => span.kind === "email");
      const hasNumber = redactionSpans.some((span) => span.kind === "ssn");
      if (hadEmail) emailsDropped += 1;
      if (hasNumber) numbersAdded += 1;
      if (!hadEmail && !hasNumber) {
        expect(redactionSpans).toEqual(defaultSpans);
        identical += 1;
      }
      compared += 1;
    }
    expect(compared).toBeGreaterThan(3000);
    expect(identical).toBeGreaterThan(300);
    expect(emailsDropped).toBeGreaterThan(300);
    expect(numbersAdded).toBeGreaterThan(300);
  });

  // TEST_SCENARIO: a name of more than 64 characters before a keyword is cut to its last 64, so the find starts later than the default one, and the value after the keyword is still found.
  it("finds the value after a name of more than 64 characters", () => {
    const text = `${"ab-".repeat(40)}password=hunter2abc9`;
    const options = { include: SENSITIVE_DATA_KINDS };
    const [expected] = findSensitiveSpans(text, options);
    const [linear] = findSensitiveSpans(text, { ...options, linear: true });
    expect(expected).toMatchObject({ kind: "password", start: 0 });
    expect(linear).toMatchObject({ kind: "password", end: expected!.end });
    expect(linear!.start).toBeGreaterThan(0);
  });

  // TEST_SCENARIO: the three shapes keep what the default shape does at its edges: a private key block with no end is a find of its own and does not swallow a later block, a block that holds a second BEGIN line ends at the first END line, and a token needs its three parts.
  it.each([
    "a -----BEGIN PRIVATE KEY----- b -----BEGIN PRIVATE KEY----- c",
    "-----BEGIN PRIVATE KEY----- x -----BEGIN RSA PRIVATE KEY----- y -----END PRIVATE KEY----- z",
    "-----BEGIN PRIVATE KEY-----a-----END PRIVATE KEY-----b-----BEGIN PRIVATE KEY-----",
    "x eyJabcdefgh-eyJabcdefgh.eyJabcdefgh.abcdefgh y",
    "eyJabcdefgh.eyJabcdefgh y eyJabcdefgh.eyJabcdefgh.abcdefgh",
    "my-long_name-password=abc123def and x_token: abc123def",
  ])("matches the default scan on %j", (text) => {
    const options = { include: SENSITIVE_DATA_KINDS };
    expect(findSensitiveSpans(text, { ...options, linear: true })).toEqual(
      findSensitiveSpans(text, options),
    );
  });

  // TEST_SCENARIO: text built to make the default shapes slow costs the linear form time in line with its length. A megabyte of dashes, underscores, dashed `eyJ` and BEGIN lines with no END is scanned in well under two seconds. The default named secret and token shapes take seconds on a tenth of that.
  it("scans text built to be slow in time that grows in line with its length", () => {
    const kinds = SENSITIVE_DATA_KINDS.filter((kind) => kind !== "email");
    for (const unit of [
      "-",
      "_",
      "a-",
      "1-",
      "eyJ-",
      "eyJabcdefgh-",
      "-----BEGIN PRIVATE KEY-----\n",
      "-----BEGIN RSA PRIVATE KEY----- AAAA\n",
    ]) {
      const text = unit.repeat(Math.ceil(1_000_000 / unit.length));
      const started = performance.now();
      findSensitiveSpans(text, { include: kinds, capped: false, linear: true });
      expect(performance.now() - started).toBeLessThan(2000);
    }
  });
});
