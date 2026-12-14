// TEST_OVERVIEW: Sentry as an Agent setting. It is off on a new agent, and the owner turns it on and off in the agent's settings; it reaches the controller on the Agent's spec, where Sentry's onboarding watches for it, and the security log names the change. It lives outside the agent's machine and gateway, so turning it pushes no runtime state. Only the owner, signed in, turns it on a sub-agent; an Agent or an API key there is refused. Storing a sub-agent pushes the tool-access policy's data again, since a sub-agent has Sentry on while its parent has.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as securityLogModule from "../../core/security-log.js";
import { stubAgentsService } from "../helpers/agents-service-stub.js";
import { refuseUndecidable } from "../../core/escalation.js";

const create = { name: "test-agent", image: "example.com/agent:latest" };

describe("an agent's Sentry switch", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // TEST_SCENARIO: a new agent has Sentry off, with no field on its spec, so its tool rules are not filled in from its description and the rules of the company security policy do not decide its calls.
  it("is off on a new agent", async () => {
    const { agents, persist } = stubAgentsService();
    await agents.create(create);
    expect(persist.mock.calls[0]![0]).not.toHaveProperty("sentry");
  });

  // TEST_SCENARIO: the switch sets the field to turn Sentry on and removes it to turn it off, so an agent switched off looks like one that never had it; each change reaches the security log.
  it.each([
    [true, true],
    [false, null],
  ])("is set from settings: %s patches %s", async (value, patched) => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const { agents, patchSpec } = stubAgentsService();
    await agents.update({ id: "agent-1", sentry: value });
    expect(patchSpec.mock.calls[0]![2]).toEqual({ sentry: patched });
    expect(log).toHaveBeenCalledWith(
      "info",
      "agent.update",
      expect.objectContaining({
        agentId: "agent-1",
        detail: expect.objectContaining({ sentry: value }),
      }),
    );
  });

  // TEST_SCENARIO: the switch changes nothing on the agent's machine, so it pushes no runtime state.
  it.each([true, false])(
    "pushes no runtime state when it turns %s",
    async (value) => {
      const { agents, pushRuntimeState } = stubAgentsService();
      await agents.update({ id: "agent-1", sentry: value });
      expect(pushRuntimeState).not.toHaveBeenCalled();
    },
  );

  // TEST_SCENARIO: an Agent, or a person's API key, turns Sentry on or off on agent-1, a sub-agent: it is refused, as web search control is, and the spec is not patched.
  it.each([
    ["an Agent", "agent", true],
    ["an Agent", "agent", false],
    ["an API key", "user", true],
    ["an API key", "user", false],
  ] as const)(
    "is the owner's to set, signed in: %s turning it %s on a sub-agent is refused",
    async (_who, kind, value) => {
      const { agents, patchSpec } = stubAgentsService(() => ({}), {
        refuseUndecidable: refuseUndecidable(
          {
            principal: { kind, id: kind === "agent" ? "builder" : "user-1" },
            parentOf: async () => "builder",
          },
          false,
        ),
      });
      await expect(
        agents.update({ id: "agent-1", sentry: value }),
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: expect.stringMatching(/^Sentry/),
      });
      expect(patchSpec).not.toHaveBeenCalled();
    },
  );

  // TEST_SCENARIO: a sub-agent is stored with no switch of its own, and the tool-access policy's data is pushed again, since its parent's switch decides whether the company security policy's rules apply to its calls; an agent made with no parent pushes nothing.
  it.each([
    ["a sub-agent", { parentAgentId: "parent-1" }, 1],
    ["an agent with no parent", {}, 0],
  ] as const)(
    "storing %s pushes the policy's data",
    async (_what, extra, pushes) => {
      const sentryChanged = vi.fn();
      const { agents, persist } = stubAgentsService(
        (id) => (id === "parent-1" ? { sentry: true } : {}),
        { sentryChanged },
      );
      await agents.create({ ...create, ...extra });
      expect(persist.mock.calls[0]![0]).not.toHaveProperty("sentry");
      expect(sentryChanged).toHaveBeenCalledTimes(pushes);
    },
  );
});
