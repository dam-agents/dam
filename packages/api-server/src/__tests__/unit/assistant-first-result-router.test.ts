// TEST_OVERVIEW: the assistant reports its first result over the Connection that
// TEST_OVERVIEW: lets it act as the person: the procedure takes an owner key that
// TEST_OVERVIEW: holds firstResult:manage, because the record it writes is of the
// TEST_OVERVIEW: person's account rather than one Agent's — an Agent key is refused,
// TEST_OVERVIEW: and the reference it carries is trimmed, may not
// TEST_OVERVIEW: smuggle control characters into a page, and is dropped when blank.
import type { ApiContext } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { AGENT_KEY_SCOPES } from "api-server-api";
import { describe, expect, it, vi } from "vitest";

import { DAM_KEY_SCOPES } from "../../modules/connections/domain/dam-connection.js";
import { agentKey, ownerKey } from "../helpers/callers.js";

function setup(user: ApiContext["user"] = ownerKey(DAM_KEY_SCOPES)) {
  const recordFirstResult = vi.fn(async (input: unknown) => input);
  const ctx = {
    assistants: { recordFirstResult },
    terms: { isAccepted: async () => true },
    user,
  } as unknown as ApiContext;
  return { caller: appRouter.createCaller(ctx), recordFirstResult };
}

describe("the assistant's first-result report", () => {
  // TEST_SCENARIO: the assistant's own key — the Connection's owner key — records a result.
  it("accepts the Connection's own key", async () => {
    const w = setup();
    await w.caller.assistants.recordFirstResult({
      kind: "schedule",
      ref: "agent-dammy/weekly",
    });
    expect(w.recordFirstResult).toHaveBeenCalledWith({
      kind: "schedule",
      ref: "agent-dammy/weekly",
    });
  });

  // TEST_SCENARIO: an Agent key cannot write the person's onboarding, whatever it holds: it is refused before the record is touched.
  it("refuses an agent key", async () => {
    const w = setup(agentKey("agent-1", AGENT_KEY_SCOPES.itself));
    await expect(
      w.caller.assistants.recordFirstResult({ kind: "schedule" }),
    ).rejects.toThrow(/never on the owner's account/);
    expect(w.recordFirstResult).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a key without the write scope is refused as well.
  it("refuses a key that does not hold firstResult:manage", async () => {
    const w = setup(ownerKey(["feed:read"]));
    await expect(
      w.caller.assistants.recordFirstResult({ kind: "artifact" }),
    ).rejects.toThrow();
    expect(w.recordFirstResult).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the reference is trimmed, a blank one is no reference, one carrying a control character is refused, and a long one is capped.
  it("cleans the reference it carries", async () => {
    const w = setup();
    await w.caller.assistants.recordFirstResult({
      kind: "artifact",
      ref: "  Weekly status  ",
    });
    expect(w.recordFirstResult).toHaveBeenLastCalledWith({
      kind: "artifact",
      ref: "Weekly status",
    });

    await w.caller.assistants.recordFirstResult({
      kind: "artifact",
      ref: "   ",
    });
    expect(w.recordFirstResult).toHaveBeenLastCalledWith({ kind: "artifact" });

    await expect(
      w.caller.assistants.recordFirstResult({
        kind: "artifact",
        ref: "a\u001b[31mred\u001b[0m",
      }),
    ).rejects.toThrow();
    await expect(
      w.caller.assistants.recordFirstResult({
        kind: "artifact",
        ref: "x".repeat(501),
      }),
    ).rejects.toThrow();
  });
});
