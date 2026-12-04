// TEST_OVERVIEW: The harnessConfig router refuses keys that do not hold settings:read, the key of another agent, or a change of config without settings:manage, before the service is reached.
import { describe, expect, it, vi } from "vitest";
import type { ApiContext } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { callerContext } from "../helpers/caller-context.js";
import { agentKey, ownerKey, person } from "../helpers/callers.js";

type User = ApiContext["user"];

function setup(user: User) {
  const harnessConfig = {
    status: vi.fn(async (_agentId: string) => ({
      supported: true,
      catalog: null,
      sessionModel: false,
      modelRouter: false,
      followsDefaults: false,
      defaultHarness: null,
      harnesses: null,
    })),
    settled: vi.fn(async (_agentId: string) => ({ settled: true })),
    snapshot: vi.fn(async (_agentId: string, _harness?: string) => ({
      hasRun: false,
      snapshot: null,
    })),
    apply: vi.fn(async () => {}),
  };
  const ctx = callerContext({ harnessConfig, user });
  markTermsProven(ctx);
  return { caller: appRouter.createCaller(ctx), harnessConfig };
}

const reads = ["status", "settled", "snapshot"] as const;

describe("harnessConfig router authorization", () => {
  it.each(reads)(
    "refuses %s to a key that does not read settings",
    async (op) => {
      const { caller, harnessConfig } = setup(ownerKey(["credentials:read"]));
      await expect(
        caller.harnessConfig[op]({ agentId: "agent-a" }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(harnessConfig[op]).not.toHaveBeenCalled();
    },
  );

  it.each(reads)("refuses %s to the key of another agent", async (op) => {
    const { caller, harnessConfig } = setup(
      agentKey("agent-a", ["settings:read"]),
    );
    await expect(
      caller.harnessConfig[op]({ agentId: "agent-b" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(harnessConfig[op]).not.toHaveBeenCalled();
  });

  it.each(reads)("serves %s for the key's own agent", async (op) => {
    const { caller, harnessConfig } = setup(
      agentKey("agent-a", ["settings:read"]),
    );
    await caller.harnessConfig[op]({ agentId: "agent-a" });
    expect(harnessConfig[op].mock.calls[0]?.[0]).toBe("agent-a");
  });

  it.each([
    { label: "a settings:read key", user: ownerKey(["settings:read"]) },
    { label: "a sessions:manage key", user: ownerKey(["sessions:manage"]) },
    { label: "a credentials:read key", user: ownerKey(["credentials:read"]) },
    {
      label: "the settings:manage key of another agent",
      user: agentKey("agent-a", ["settings:manage"]),
    },
  ])("refuses set to $label", async ({ user }) => {
    const { caller, harnessConfig } = setup(user);
    await expect(
      caller.harnessConfig.set({ agentId: "agent-b", model: "m" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(harnessConfig.apply).not.toHaveBeenCalled();
  });

  it("applies set for a browser session", async () => {
    const { caller, harnessConfig } = setup(person());
    await caller.harnessConfig.set({ agentId: "agent-b", model: "m" });
    expect(harnessConfig.apply).toHaveBeenCalledWith("agent-b", { model: "m" });
  });
});
