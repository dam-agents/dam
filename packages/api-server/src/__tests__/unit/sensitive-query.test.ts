// TEST_OVERVIEW: what the platform finds in a web search's query that looks like personal data or a secret. It finds by shape: an email address, a phone number, a payment card number and a bank account number that pass their checksums, a provider key with a known prefix, a token, a private key block, and a value assigned to a name such as `password`. It must stay quiet on what agents search for every day, such as versions, commit ids, hashes, dates and error codes, since every false find stops a search for the owner. An approval records the kinds found in the whole query and the places in the part it shows.
import { describe, expect, it } from "vitest";
import {
  findSensitiveSpans,
  flaggedQueryOf,
  MAX_CHECKED_QUERY_LENGTH,
  maskedQuery,
} from "../../modules/approvals/domain/sensitive-query.js";

function found(query: string): string[] {
  return findSensitiveSpans(query).map(
    (span) => `${span.kind}:${query.slice(span.start, span.end)}`,
  );
}

describe("sensitive data in a search query", () => {
  // TEST_SCENARIO: each kind is found with the exact text that holds it, so the approval can mark that text and nothing around it.
  it.each([
    ["who is jana.novak@example.com", ["email:jana.novak@example.com"]],
    ["mail to jana@example.com: no reply", ["email:jana@example.com"]],
    ["call +420 777 123 456 today", ["phone:+420 777 123 456"]],
    ["owner of (415) 555-2671", ["phone:(415) 555-2671"]],
    ["owner of 415-555-2671", ["phone:415-555-2671"]],
    ["charge 4111 1111 1111 1111 failed", ["payment_card:4111 1111 1111 1111"]],
    ["card 4111 1111 1111 1111 123", ["payment_card:4111 1111 1111 1111"]],
    ["pay 4111111111111111 123 12/26", ["payment_card:4111111111111111"]],
    ["order 12 4111-1111-1111-1111", ["payment_card:4111-1111-1111-1111"]],
    ["amex 3782 822463 10005 declined", ["payment_card:3782 822463 10005"]],
    ["DB_PASSWORD=hunter2abc refused", ["password:DB_PASSWORD=hunter2abc"]],
    [
      "export GITHUB_TOKEN=abcdef123456 fails",
      ["password:GITHUB_TOKEN=abcdef123456"],
    ],
    [
      "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI7K rejected",
      ["password:AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI7K"],
    ],
    [
      'config {"password": "hunter2abc9"} invalid',
      ['password:password": "hunter2abc9'],
    ],
    [
      "my_password = 'hunter2abc' wrong",
      ["password:my_password = 'hunter2abc"],
    ],
    [
      "401 with sk-proj-Ab3dEfGh1jKlMn0pQrStUv",
      ["api_key:sk-proj-Ab3dEfGh1jKlMn0pQrStUv"],
    ],
    [
      "login jana@mail.example.com:Passw0rd! fails",
      ["email:jana@mail.example.com"],
    ],
    [
      "transfer to DE89 3704 0044 0532 0130 00 bounced",
      ["iban:DE89 3704 0044 0532 0130 00"],
    ],
    ["account GB82WEST12345698765432", ["iban:GB82WEST12345698765432"]],
    ["is AKIAIOSFODNN7EXAMPLE leaked", ["api_key:AKIAIOSFODNN7EXAMPLE"]],
    [
      "error with ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      ["api_key:ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
    ],
    [
      "401 for sk-ant-api03-abcdefghijklmnopqrstuvwx",
      ["api_key:sk-ant-api03-abcdefghijklmnopqrstuvwx"],
    ],
    [
      "slack xoxb-1234567890-abcdefghij rejected",
      ["api_key:xoxb-1234567890-abcdefghij"],
    ],
    [
      "decode eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij12345",
      [
        "token:eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij12345",
      ],
    ],
    [
      "curl -H Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345 fails",
      ["token:Bearer abcdefghijklmnopqrstuvwxyz012345"],
    ],
    [
      "postgres login fails password=Tr0ub4dor&3 on host",
      ["password:password=Tr0ub4dor&3"],
    ],
    [
      "config api_key: 9f8a7b6c5d4e3f2a rejected",
      ["password:api_key: 9f8a7b6c5d4e3f2a"],
    ],
    [
      "parse -----BEGIN RSA PRIVATE KEY----- MIIEow -----END RSA PRIVATE KEY----- error",
      [
        "private_key:-----BEGIN RSA PRIVATE KEY----- MIIEow -----END RSA PRIVATE KEY-----",
      ],
    ],
  ])("finds the data in %j", (query, expected) => {
    expect(found(query)).toEqual(expected);
  });

  // TEST_SCENARIO: the everyday queries of an agent hold digits, dots, at-signs and long hex strings that are not personal data. None of them is flagged: a package with a scope or a version, a commit id, a hash, a date, a timestamp, an IP address, a card-like number that fails its checksum, a word before a colon, and a question about passwords.
  it.each([
    "k3s v1.31.4+k3s1 release notes",
    "npm install @types/node@22.1.0 fails",
    "git revert 9fceb02d0ae598e95dc970b74767f19372d61af8",
    "git clone git@github.com:dam-agents/dam.git permission denied",
    "pip install requests@2.32 breaks",
    "git clone git@gitlab.example.com:team/repo.git fails",
    "scp deploy@build.internal.corp.net:/var/log/x . hangs",
    "2023 2024 2025 2026 revenue",
    "tracking number 1234567890123452 status",
    "python 3.12 pwd=os.getcwd() returns None",
    "how to reset password = forgot in django",
    "sk-learn-random-forest-classifier-example",
    "max_tokens=4096 too small",
    "what is a refresh token: explained",
    "sha256 e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    "what happened on 2026-12-01",
    "unix time 1733011200000 to date",
    "ping 192.168.1.254 no route to host",
    "order number 1234 5678 9012 3456 format",
    "ISO 8601 date format 2026-12-01T10:00:00Z",
    "how to reset a forgotten password: step by step",
    "password: requirements for PCI compliance",
    "how to rotate an API key in AWS",
    "python 3.13 vs 3.12 performance",
    "error code 0x80070005 access denied",
    "IBAN format for Germany",
    "RFC 7519 JWT claims",
    "tel 555-0100 fictional numbers",
  ])("leaves %j alone", (query) => {
    expect(found(query)).toEqual([]);
  });

  // TEST_SCENARIO: a card number rarely stands alone. With a security code after it or an order number before it, the digits around it must not hide it: the find is the card number alone.
  it("finds a card number among other digits", () => {
    expect(found("order 12 4111 1111 1111 1111 123")).toEqual([
      "payment_card:4111 1111 1111 1111",
    ]);
  });

  // TEST_SCENARIO: some shapes cost time that grows fast with the length of the text, and the check runs on the api-server's one thread. A text at the length limit is checked in well under a second even when it is built to be slow, and a longer one is not checked at all.
  it("checks a text of the longest length quickly and no longer one", () => {
    for (const slow of ["a", "eyJ", "1 ", "a.", "+1"]) {
      const text = slow
        .repeat(MAX_CHECKED_QUERY_LENGTH)
        .slice(0, MAX_CHECKED_QUERY_LENGTH);
      const started = performance.now();
      findSensitiveSpans(text);
      expect(performance.now() - started).toBeLessThan(500);
    }
    expect(() =>
      findSensitiveSpans("a".repeat(MAX_CHECKED_QUERY_LENGTH + 1)),
    ).toThrow(RangeError);
  });

  // TEST_SCENARIO: a Slack card shows a flagged query before the owner answered, and Slack is outside the cluster. The card's query has each found text replaced by its kind, and keeps the words around it.
  it("replaces each found text by its kind for a card", () => {
    const query = "who is jana@example.com key AKIAIOSFODNN7EXAMPLE now";
    expect(maskedQuery(query, findSensitiveSpans(query))).toBe(
      "who is [an email address] key [an API key] now",
    );
    expect(maskedQuery("dam release notes", [])).toBe("dam release notes");
  });

  // TEST_SCENARIO: a key pasted after `api_key=` matches two shapes. The find that starts first stays and the other is dropped, so the approval marks each character once.
  it("keeps one find where two overlap", () => {
    const spans = findSensitiveSpans("api_key=AKIAIOSFODNN7EXAMPLE");
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({ start: 0, end: 28 });
  });

  // TEST_SCENARIO: an approval shows only the first part of a long query. Every kind found in the whole query is recorded, in a fixed order, while only the places inside the shown part are, and a place that crosses the cut ends at it.
  it("records every kind, and the places in the shown part", () => {
    const query = "mail jana@example.com card 4111 1111 1111 1111";
    const spans = findSensitiveSpans(query);

    expect(flaggedQueryOf(spans, query.length)).toEqual({
      kinds: ["email", "payment_card"],
      spans: [
        { kind: "email", start: 5, end: 21 },
        { kind: "payment_card", start: 27, end: 46 },
      ],
    });
    expect(flaggedQueryOf(spans, 30)).toEqual({
      kinds: ["email", "payment_card"],
      spans: [
        { kind: "email", start: 5, end: 21 },
        { kind: "payment_card", start: 27, end: 30 },
      ],
    });
    expect(flaggedQueryOf(spans, 10)?.spans).toEqual([
      { kind: "email", start: 5, end: 10 },
    ]);
    expect(flaggedQueryOf([], query.length)).toBeNull();
  });
});
