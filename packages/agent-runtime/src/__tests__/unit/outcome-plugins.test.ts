// TEST_OVERVIEW: the result of a satellite Job reaches the agent as a new turn. The event carries the agent's saved default, so the new Session it opens runs on that model.
import { SessionMode, SessionType } from "api-server-api";
import type { EventContext } from "agent-runtime-api";
import { describe, expect, it } from "vitest";
import type { TriggerSessionDriver } from "../../modules/acp/index.js";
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

function fakeDriver() {
  const calls: Parameters<TriggerSessionDriver["start"]>[0][] = [];
  const driver: TriggerSessionDriver = {
    cancel: async () => true,
    async start(opts) {
      calls.push(opts);
      return { sessionId: "s-1" };
    },
  };
  return { driver, calls };
}

describe("outcome plugins", () => {
  // TEST_SCENARIO: a satellite outcome opens a regular chat Session on the saved default it carries.
  it("opens a satellite outcome's Session on the event's model", async () => {
    const { driver, calls } = fakeDriver();
    const handler = createSatelliteOutcomePlugin({ driver }).bindEvent!(
      "satellite-outcome",
      { impl: "satellite-outcome" },
    );
    await handler({ task: "Job done.", refs: ["sat#1"], ...pair }, ctx);
    expect(calls[0]?.platformMeta).toEqual({
      type: SessionType.Regular,
      mode: SessionMode.Chat,
      follows: "chat",
      ...pair,
    });
  });
});
