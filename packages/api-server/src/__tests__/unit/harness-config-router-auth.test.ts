// TEST_OVERVIEW: The harnessConfig router, through the enforcement point, refuses API keys that lack a read of the Agent's settings, a key made for another Agent, and a change of the settings without harnessConfig:manage, before the service is reached.
import { describe, expect, it, vi } from "vitest";
import { KEY_PERMISSIONS, ROLES, type Authenticated } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import {
  agentKeyCaller,
  callerContext,
  signedIn,
  userKeyCaller,
} from "../helpers/caller-context.js";

function setup(user: Authenticated) {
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
    snapshot: vi.fn(async (_agentId: string, _harness?: string) => ({
      hasRun: false,
      snapshot: null,
    })),
    apply: vi.fn(async () => {}),
  };
  const ctx = callerContext({ harnessConfig }, user);
  markTermsProven(ctx);
  return { caller: appRouter.createCaller(ctx), harnessConfig };
}

const reads = ["status", "snapshot"] as const;

describe("harnessConfig router authorization", () => {
  // TEST_SCENARIO: a key holding no read of the Agent's settings is refused the read, and the service is never asked.
  it.each(reads)("refuses %s to a key without an agent scope", async (op) => {
    const { caller, harnessConfig } = setup(
      userKeyCaller(["credentials:read"]),
    );
    await expect(
      caller.harnessConfig[op]({ agentId: "agent-a" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(harnessConfig[op]).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a key made for one Agent proves that Agent, which holds no role on another Agent of the account, so the other Agent is not found for it.
  it.each(reads)(
    "refuses %s for an agent the key is not bound to",
    async (op) => {
      const { caller, harnessConfig } = setup(
        agentKeyCaller("agent-a", ROLES.agent),
      );
      await expect(
        caller.harnessConfig[op]({ agentId: "agent-b" }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(harnessConfig[op]).not.toHaveBeenCalled();
    },
  );

  // TEST_SCENARIO: a key made for one Agent reads that Agent's settings.
  it.each(reads)("serves %s for the key's own agent", async (op) => {
    const { caller, harnessConfig } = setup(
      agentKeyCaller("agent-a", ROLES.agent),
    );
    await caller.harnessConfig[op]({ agentId: "agent-a" });
    expect(harnessConfig[op].mock.calls[0]?.[0]).toBe("agent-a");
  });

  // TEST_SCENARIO: an owner key without harnessConfig:manage is refused a change of the settings; a key made for one Agent is refused one on itself, since no Agent role includes it, and does not find another Agent.
  it.each([
    {
      label: "an owner key holding every read",
      user: userKeyCaller(KEY_PERMISSIONS.filter((p) => p.endsWith(":read"))),
      code: "FORBIDDEN",
    },
    {
      label:
        "an owner key holding every key permission but harnessConfig:manage",
      user: userKeyCaller(
        KEY_PERMISSIONS.filter((p) => p !== "harnessConfig:manage"),
      ),
      code: "FORBIDDEN",
    },
    {
      label: "an Agent's key, on its own agent",
      user: agentKeyCaller("agent-b", ROLES.agent),
      code: "FORBIDDEN",
    },
    {
      label: "an Agent's key, on another agent",
      user: agentKeyCaller("agent-a", ROLES.agent),
      code: "NOT_FOUND",
    },
  ])("refuses set to $label", async ({ user, code }) => {
    const { caller, harnessConfig } = setup(user);
    await expect(
      caller.harnessConfig.set({ agentId: "agent-b", model: "m" }),
    ).rejects.toMatchObject({ code });
    expect(harnessConfig.apply).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the owner signed in changes the settings.
  it("applies set for a browser session", async () => {
    const { caller, harnessConfig } = setup(signedIn());
    await caller.harnessConfig.set({ agentId: "agent-b", model: "m" });
    expect(harnessConfig.apply).toHaveBeenCalledWith("agent-b", { model: "m" });
  });
});
