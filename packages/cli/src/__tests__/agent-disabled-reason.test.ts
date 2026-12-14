// TEST_OVERVIEW: a command that cannot reach a disabled Agent says it is disabled and names the command that brings it back, rather than "could not connect" or the transport's "the agent is stopped".
import { describe, expect, it } from "vitest";

import {
  disabledAgentReason,
  startFailure,
} from "../modules/agent/commands/wait-or-exit.js";
import type { AgentService } from "../modules/agent/services/agent-service.js";

const serviceWith = (agent: Record<string, unknown>) =>
  ({
    get: async () => ({ ok: true, value: agent }),
  }) as unknown as AgentService;

describe("why a disabled agent does not answer", () => {
  // TEST_SCENARIO: a disabled agent's start failure is its disable, with the enable command, whatever its machine's state reads.
  it("names the disable and the enable command", async () => {
    const svc = serviceWith({
      name: "helper",
      state: "hibernated",
      disabled: true,
    });
    const expected =
      "it is disabled; `dam agent enable helper` turns it back on";
    expect(await startFailure(svc, "agent-1")).toBe(expected);
    expect(await disabledAgentReason(svc, "agent-1")).toBe(expected);
  });

  // TEST_SCENARIO: an enabled agent has no disabled reason, so the other explanations still apply.
  it("says nothing for an enabled agent", async () => {
    const svc = serviceWith({
      name: "helper",
      state: "hibernated",
      disabled: false,
    });
    expect(await disabledAgentReason(svc, "agent-1")).toBeNull();
    expect(await startFailure(svc, "agent-1")).toBeNull();
  });
});
