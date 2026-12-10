// TEST_OVERVIEW: a spend record's dialect says which API the call was made on, and the gateway now says `unrecognized` for a paid request whose path it does not know. Such a call is metered like any other, so the check sees it and can refuse it; a dialect nobody writes is still refused a record, so a typo cannot become spend. A record never says who pays: the api-server decides that from the calling Agent, so a payer the gateway stamps is not read.
import { describe, expect, it } from "vitest";
import { PLATFORM_REFUSAL_HEADER } from "api-server-api";
import { refusalFor } from "../../modules/spend/domain/refusal.js";
import { parseSpendMetadata } from "../../modules/spend/infrastructure/spend-metadata.js";

const unstamped = {
  billable: true,
  call_id: "1-worker-1",
  path: "/v1/messages/batches",
};
const record = { ...unstamped, payer: "agent-1" };

describe("a spend record's dialect", () => {
  // TEST_SCENARIO: the gateway reports a paid request on a path it does not know, and the record carries it, so the call is priced and refused like any other.
  it("takes an unrecognized dialect", () => {
    expect(
      parseSpendMetadata({ ...record, dialect: "unrecognized" }),
    ).toMatchObject({
      dialect: "unrecognized",
      path: "/v1/messages/batches",
    });
  });

  // TEST_SCENARIO: a dialect the gateway never writes is not a record: a misspelling must not put a call into the ledger.
  it("refuses a dialect nobody writes", () => {
    expect(parseSpendMetadata({ ...record, dialect: "brand-new" })).toBeNull();
  });

  // TEST_SCENARIO: a call on an unrecognized path is refused the way a model call is, so the harness stops instead of retrying, and the refusal says the day's quota is spent.
  it("refuses an unrecognized call with the quota answer", () => {
    const refusal = refusalFor(
      { dialect: "unrecognized", provider: "anthropic" },
      "Spend quota exceeded for today.",
      new Date("2026-12-04T10:00:00Z"),
    );
    expect(refusal.status).toBe(429);
    expect(refusal.headers[PLATFORM_REFUSAL_HEADER]).toBe("spend");
    expect(refusal.headers["x-should-retry"]).toBe("false");
    expect(refusal.body).toContain("Spend quota exceeded");
  });
});

describe("a spend record's payer", () => {
  // TEST_SCENARIO: who pays for a call is not the gateway's to say. A record that names a payer is read without it, and a record that names none is a record all the same.
  it("reads no payer from a record and needs none", () => {
    const named = parseSpendMetadata({ ...record, dialect: "openai-chat" });
    expect(named).not.toBeNull();
    expect(named).not.toHaveProperty("payer");

    expect(
      parseSpendMetadata({ ...unstamped, dialect: "openai-chat" }),
    ).toMatchObject({ callId: "1-worker-1", dialect: "openai-chat" });
  });
});
