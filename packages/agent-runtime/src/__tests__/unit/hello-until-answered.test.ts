// TEST_OVERVIEW: agent-runtime says hello until the api-server answers. Until then the api-server delivers the agent nothing, so a hello that hangs, such as one whose connection died with no reset, must be given up and sent again instead of waiting on the HTTP client's own timeout; a hello that fails is sent again after a growing wait.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { helloUntilAnswered } from "../../modules/runtime-channel/services/hello-until-answered.js";

describe("hello until answered", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  // TEST_SCENARIO: the first hello goes out on a connection that dies with no reset, and gets no answer at all. The attempt is given up after its 5 s, its request is aborted so the connection closes, and the next hello, answered, is what the runtime returns.
  it("gives up a hello that gets no answer, and sends another", async () => {
    const signals: AbortSignal[] = [];
    const log = vi.fn();
    const answered = helloUntilAnswered({
      log,
      attempt: (signal) => {
        signals.push(signal);
        return signals.length === 1
          ? new Promise<never>(() => {})
          : Promise.resolve({ permissionWaitMs: 7 });
      },
    });

    await vi.advanceTimersByTimeAsync(4_999);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1 + 100);
    await expect(answered).resolves.toEqual({ permissionWaitMs: 7 });
    expect(signals).toHaveLength(2);
    expect(signals[0]!.aborted).toBe(true);
    expect(log).toHaveBeenCalledWith(
      "[runtime] hello failed: no answer in 5000 ms",
    );
  });

  // TEST_SCENARIO: the api-server refuses hellos for a while, as when it is not up yet. Each failure is logged and the next hello waits twice as long as the one before, from 100 ms, so a short outage costs little and a long one does not flood the api-server.
  it("sends a failed hello again after a growing wait", async () => {
    const sentAt: number[] = [];
    const answered = helloUntilAnswered({
      log: () => {},
      attempt: async () => {
        sentAt.push(Date.now());
        if (sentAt.length < 4) throw new Error("connection refused");
        return "hello";
      },
    });

    await vi.advanceTimersByTimeAsync(100 + 200 + 400);
    await expect(answered).resolves.toBe("hello");
    expect(sentAt.slice(1).map((at, i) => at - sentAt[i]!)).toEqual([
      100, 200, 400,
    ]);
  });
});
