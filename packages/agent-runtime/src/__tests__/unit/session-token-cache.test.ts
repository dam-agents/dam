// TEST_OVERVIEW: the runtime's Session tokens, asked of the api-server for each Session reference. A known token needs no wait and is not asked for again; Sessions that start at once with one reference share one request. A request that fails or takes longer than the time limit ends the wait without a token and never rejects, and the next Session of that reference asks again.
import { describe, expect, it, vi } from "vitest";
import { createSessionTokenCache } from "../../modules/acp/infrastructure/session-tokens.js";

describe("the runtime's Session tokens", () => {
  // TEST_SCENARIO: two Sessions of one reference start at once; one request goes, both wait for it, and the token is then known with no wait.
  it("asks once per reference and keeps the answer", async () => {
    const issue = vi.fn(async (ref: string) => `token-of-${ref}`);
    const tokens = createSessionTokenCache({ issue });
    expect(tokens.tokenOf("ref-a")).toBeNull();
    const first = tokens.pending("ref-a");
    expect(tokens.pending("ref-a")).toBe(first);
    await first;
    expect(tokens.tokenOf("ref-a")).toBe("token-of-ref-a");
    expect(tokens.pending("ref-a")).toBeNull();
    expect(issue).toHaveBeenCalledTimes(1);
  });

  // TEST_SCENARIO: the api-server refuses once, then answers; the first wait ends without a token, and the next start of that reference asks again and gets it.
  it("asks again after a failed request", async () => {
    const log: string[] = [];
    let calls = 0;
    const tokens = createSessionTokenCache({
      issue: async () => {
        calls += 1;
        if (calls === 1) throw new Error("refused");
        return "second-try";
      },
      log: (message) => log.push(message),
    });
    await expect(tokens.pending("ref-a")).resolves.toBeUndefined();
    expect(tokens.tokenOf("ref-a")).toBeNull();
    expect(log).toHaveLength(1);
    await tokens.pending("ref-a");
    expect(tokens.tokenOf("ref-a")).toBe("second-try");
  });

  // TEST_SCENARIO: the api-server does not answer; the wait ends at the time limit without a token, so the Session starts rather than hang.
  it("ends the wait at the time limit", async () => {
    vi.useFakeTimers();
    try {
      const tokens = createSessionTokenCache({
        issue: () => new Promise<string>(() => {}),
        timeoutMs: 50,
      });
      const wait = tokens.pending("ref-a");
      await vi.advanceTimersByTimeAsync(50);
      await expect(wait).resolves.toBeUndefined();
      expect(tokens.tokenOf("ref-a")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
