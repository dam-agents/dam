// TEST_OVERVIEW: the result of a satellite Job reaches the agent as a turn in the Session whose call started the Job, while this runtime still holds it (#7611); else it opens a new Session. The event carries the agent's saved default, so that new Session runs on that model.
import { SessionMode, SessionType } from "api-server-api";
import type { EventContext } from "agent-runtime-api";
import { describe, expect, it } from "vitest";
import {
  PromptRefusedError,
  type TriggerSessionDriver,
} from "../../modules/acp/index.js";
import { createSatelliteOutcomePlugin } from "../../modules/runtime-channel/drivers/session-event-plugins.js";

const ctx: EventContext = {
  eventId: "evt-1:1",
  agentHome: "",
  pluginStateDir: "",
  log: () => {},
};

const pair = {
  harness: "claude-code",
  provider: "conn-1",
  model: "ibm/aws/claude-sonnet-5-5",
};

function fakeDriver(resumeError?: Error) {
  const calls: Parameters<TriggerSessionDriver["start"]>[0][] = [];
  const driver: TriggerSessionDriver = {
    cancel: async () => true,
    async start(opts) {
      calls.push(opts);
      if (resumeError && opts.resumeSessionId) throw resumeError;
      return { sessionId: "s-1" };
    },
  };
  return { driver, calls };
}

function handlerFor(driver: TriggerSessionDriver) {
  return createSatelliteOutcomePlugin({
    driver,
    findOriginSession: (origin) =>
      "sessionId" in origin && origin.sessionId === "session-a"
        ? origin.sessionId
        : undefined,
  }).bindEvent!("satellite-outcome", { impl: "satellite-outcome" });
}

const outcome = { task: "Job done.", refs: ["sat#1"], ...pair };

describe("outcome plugins", () => {
  // TEST_SCENARIO: a satellite outcome with no Session it can go back to opens a regular chat Session on the saved default it carries.
  it("opens a new Session when the event names none, or one that is gone", async () => {
    const { driver, calls } = fakeDriver();
    await handlerFor(driver)(outcome, ctx);
    await handlerFor(driver)({ ...outcome, sessionId: "deleted" }, ctx);
    for (const call of calls)
      expect(call.platformMeta).toEqual({
        type: SessionType.Regular,
        mode: SessionMode.Chat,
        follows: "chat",
        ...pair,
      });
  });

  // TEST_SCENARIO: the starting Session exists, so the outcome joins its queue as a scheduled prompt does, on that Session's model.
  it("resumes the Session that started the Job", async () => {
    const { driver, calls } = fakeDriver();
    await handlerFor(driver)({ ...outcome, sessionId: "session-a" }, ctx);
    expect(calls).toEqual([
      {
        task: "Job done.",
        resumeSessionId: "session-a",
        unattended: true,
        keepSessionModel: true,
      },
    ]);
  });

  // TEST_SCENARIO: a refusal falls back to a new Session; any other failure is thrown so the event runs again, since the prompt may have been taken.
  it("falls back only when the Session refuses the prompt", async () => {
    const refused = fakeDriver(new PromptRefusedError("queue full"));
    await handlerFor(refused.driver)(
      { ...outcome, sessionId: "session-a" },
      ctx,
    );
    expect(refused.calls[1]?.platformMeta).toBeDefined();

    const dropped = fakeDriver(new Error("connection closed"));
    await expect(
      handlerFor(dropped.driver)({ ...outcome, sessionId: "session-a" }, ctx),
    ).rejects.toThrow("connection closed");
    expect(dropped.calls).toHaveLength(1);
  });
});
