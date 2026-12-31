// TEST_OVERVIEW: the text that goes to an agent or a model with its personal data and secrets replaced by their kind in brackets. A social security number, a phone number, a payment card number, a bank account number, a key, a token, a private key and a password are replaced, and an email address stays. The same text always gives the same result, redacting a redacted text changes nothing, and a text of any size is scanned in time that grows in line with its length.
import {
  findSensitiveSpans,
  MAX_CHECKED_QUERY_LENGTH,
  REDACTION_SCAN,
  redactSensitive,
  SENSITIVE_DATA_KINDS,
} from "api-server-api";
import { describe, expect, it } from "vitest";

describe("redacting sensitive data from a text", () => {
  // TEST_SCENARIO: each kind is replaced by its name in brackets and the words around it stay, so an agent still reads what the user asked.
  it.each([
    ["call 415-555-2671 today", "call [a phone number] today"],
    ["call +420 777 123 456 today", "call [a phone number] today"],
    [
      "charge 4111 1111 1111 1111 failed",
      "charge [a payment card number] failed",
    ],
    [
      "transfer to DE89 3704 0044 0532 0130 00 bounced",
      "transfer to [a bank account number] bounced",
    ],
    ["is AKIAIOSFODNN7EXAMPLE leaked", "is [an API key] leaked"],
    [
      "decode eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij12345 now",
      "decode [an access token] now",
    ],
    [
      "curl -H Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345 fails",
      "curl -H Authorization: [an access token] fails",
    ],
    ["DB_PASSWORD=hunter2abc refused", "[a password] refused"],
    [
      "key -----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY----- end",
      "key [a private key] end",
    ],
    ["my ssn is 123-45-6789 ok", "my ssn is [a social security number] ok"],
  ])("replaces the data in %j", (text, expected) => {
    expect(redactSensitive(text)).toBe(expected);
  });

  // TEST_SCENARIO: an email address is not redacted, since people write mail addresses in everyday prompts, while a phone number in the same text is. A text with nothing to find comes back as it is.
  it("keeps an email address and replaces a phone number beside it", () => {
    expect(redactSensitive("mail jana@example.com or call 415-555-2671")).toBe(
      "mail jana@example.com or call [a phone number]",
    );
    expect(redactSensitive("release notes for k3s v1.31.4+k3s1")).toBe(
      "release notes for k3s v1.31.4+k3s1",
    );
  });

  // TEST_SCENARIO: a social security number is three digits, two digits and four digits with a dash or a space between them. Nine digits with no separator count only after `ssn` or `social security`. Numbers that are never issued, a longer number around it and nine digits with no word before them are left alone.
  it.each([
    ["123-45-6789", "[a social security number]"],
    ["123 45 6789", "[a social security number]"],
    ["SSN: 123456789", "SSN: [a social security number]"],
    [
      "my social security number is 123456789.",
      "my social security number is [a social security number].",
    ],
    ["(123-45-6789)", "([a social security number])"],
    ["ssn 000-12-3456", "ssn 000-12-3456"],
    ["666-12-3456", "666-12-3456"],
    ["900-12-3456", "900-12-3456"],
    ["999-12-3456", "999-12-3456"],
    ["123-00-6789", "123-00-6789"],
    ["123-45-0000", "123-45-0000"],
    ["ssn 000123456", "ssn 000123456"],
    ["order 123456789 shipped", "order 123456789 shipped"],
    ["1123-45-6789", "1123-45-6789"],
    ["123-45-67890", "123-45-67890"],
    ["123-45-6789a", "123-45-6789a"],
    ["A123-45-6789", "A123-45-6789"],
    [`ssn ${"x".repeat(50)} 123456789`, `ssn ${"x".repeat(50)} 123456789`],
  ])("handles the number in %j", (text, expected) => {
    expect(redactSensitive(text)).toBe(expected);
  });

  // TEST_SCENARIO: the placeholders hold no shape the scan finds, so a text that was redacted once comes back the same when it is redacted again. This is needed since a prompt that is held or replayed passes the redaction more than once.
  it("changes nothing when it redacts a redacted text", () => {
    const corpus = [
      "ssn 123-45-6789 phone 415-555-2671 card 4111 1111 1111 1111",
      "password: hunter2abc9 token=abcdef123456 api_key: 9f8a7b6c5d4e3f2a",
      "DB_PASSWORD=hunter2abc and GITHUB_TOKEN=abcdef123456",
      "Bearer abcdefghijklmnopqrstuvwxyz012345 AKIAIOSFODNN7EXAMPLE",
      "-----BEGIN PRIVATE KEY-----\nMIIEow\n-----END PRIVATE KEY-----",
      "-----BEGIN PRIVATE KEY----- with no end",
      "DE89 3704 0044 0532 0130 00 and GB82WEST12345698765432",
      "social security 123456789 and ssn: 987-65-4321",
      "mail jana@example.com and +420 777 123 456",
    ];
    for (const text of corpus) {
      const once = redactSensitive(text);
      expect(once).not.toBe(text);
      expect(redactSensitive(once)).toBe(once);
    }
  });

  // TEST_SCENARIO: the same text always gives the same result, so a model's prompt cache sees the same prefix on every call.
  it("gives the same result for the same text", () => {
    const text = "ssn 123-45-6789 call 415-555-2671 key AKIAIOSFODNN7EXAMPLE";
    expect(redactSensitive(text)).toBe(redactSensitive(text));
  });

  // TEST_SCENARIO: a key pasted after `api_key=` matches two shapes, and a number can sit next to another find. The finds the scan reports never overlap, so each character is replaced once.
  it("keeps one find where two overlap", () => {
    const text =
      "api_key=AKIAIOSFODNN7EXAMPLE ssn 123-45-6789 card 4111 1111 1111 1111 123-45-6789";
    const spans = findSensitiveSpans(text, {
      include: SENSITIVE_DATA_KINDS,
      linear: true,
    });
    for (let i = 1; i < spans.length; i += 1)
      expect(spans[i]!.start).toBeGreaterThanOrEqual(spans[i - 1]!.end);
    expect(redactSensitive("api_key=AKIAIOSFODNN7EXAMPLE")).toBe(
      "[a password]",
    );
    expect(redactSensitive(text)).toBe(
      "[a password] ssn [a social security number] card [a payment card number] [a social security number]",
    );
  });

  // TEST_SCENARIO: with no options a scan stays what a web search needs: it finds an email address and no social security number, and refuses a text over the limit. The redaction profile is the other way round: no email address, a social security number, no limit. Options add a kind, take one out and lift the limit.
  it("changes what a scan looks for with its options", () => {
    const query = "ssn 123-45-6789 mail jana@example.com call 415-555-2671";
    const kindsOf = (options?: Parameters<typeof findSensitiveSpans>[1]) =>
      findSensitiveSpans(query, options).map((span) => span.kind);

    expect(kindsOf()).toEqual(["email", "phone"]);
    expect(kindsOf(REDACTION_SCAN)).toEqual(["ssn", "phone"]);
    expect(kindsOf({ include: SENSITIVE_DATA_KINDS })).toEqual([
      "ssn",
      "email",
      "phone",
    ]);
    expect(kindsOf({ include: ["phone"] })).toEqual(["phone"]);
    expect(kindsOf({ exclude: ["phone"] })).toEqual(["email"]);
    const long = "a ".repeat(MAX_CHECKED_QUERY_LENGTH);
    expect(() => findSensitiveSpans(long)).toThrow(RangeError);
    expect(findSensitiveSpans(long, { capped: false })).toEqual([]);
    expect(findSensitiveSpans(long, REDACTION_SCAN)).toEqual([]);
  });

  // TEST_SCENARIO: a name longer than 64 characters in front of a keyword does not hide the value that follows it.
  it("replaces a value after a very long name", () => {
    const text = `${"a".repeat(100)}_password=hunter2abc9 next`;
    const redacted = redactSensitive(text);
    expect(redacted).not.toContain("hunter2abc9");
    expect(redacted).toMatch(/\[a password\] next$/);
  });

  // TEST_SCENARIO: the redaction has no length limit, and text built to be slow is scanned in time that grows in line with its length. A tool result or a model request can be a megabyte, so each text of that size is redacted in well under two seconds, and a find at its end is still found.
  it("redacts a text of a megabyte quickly", () => {
    const size = 1_000_000;
    const slowTexts = [
      "-",
      "_",
      "a-",
      "a_",
      "1 ",
      "1-",
      "@",
      "+1",
      "eyJ-",
      "sk-",
      "glpat-",
      "Bearer ",
      "DE89 AAAA ",
      "123-45-",
      "-----BEGIN PRIVATE KEY-----\n",
      "-----BEGIN RSA PRIVATE KEY----- AAAA\n",
      "The deploy of build 4821 finished on Tuesday; ask Jana about it. ",
    ];
    for (const unit of slowTexts) {
      const text = `${unit.repeat(Math.ceil(size / unit.length)).slice(0, size)} ssn 123-45-6789`;
      const started = performance.now();
      const redacted = redactSensitive(text);
      expect(performance.now() - started).toBeLessThan(2000);
      expect(redacted.endsWith(" ssn [a social security number]")).toBe(true);
    }
  });
});
