// TEST_OVERVIEW: The attention record's rows for one agent serve a provisional session list while the agent wakes. Only the agent's owner reads them, through the rows filed under that owner; an API key bound to another agent is told it does not exist before the service is reached.
import { describe, expect, it, vi } from "vitest";
import { ROLES, type Authenticated } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";

import type { AttentionRecordRow } from "../../modules/attention/domain/types.js";
import type { AttentionRepository } from "../../modules/attention/infrastructure/attention-repository.js";
import { createAttentionService } from "../../modules/attention/services/attention-service.js";
import {
  agentKeyCaller,
  callerContext,
  userKeyCaller,
} from "../helpers/caller-context.js";

const row = (
  agentId: string,
  sessionId: string,
  ownerSub: string,
): AttentionRecordRow => ({
  agentId,
  sessionId,
  ownerSub,
  mode: "chat",
  type: "regular",
  title: `title ${sessionId}`,
  scheduleId: null,
  threadTs: null,
  harness: null,
  createdAt: new Date("2026-10-01T10:00:00Z"),
  activityAt: new Date("2026-10-02T10:00:00Z"),
  seenAt: null,
  working: true,
  failed: false,
  promptedAt: null,
});

const rows = [
  row("agent-a", "s1", "owner-1"),
  row("agent-a", "s2", "owner-2"),
  row("agent-b", "s3", "owner-1"),
];

function service(ownerSub: string, owned: readonly string[]) {
  const listForOwnerAgent = vi.fn(
    async (owner: string, agentId: string, limit: number) =>
      rows
        .filter((r) => r.ownerSub === owner && r.agentId === agentId)
        .slice(0, limit),
  );
  const repo = { listForOwnerAgent } as unknown as AttentionRepository;
  return {
    listForOwnerAgent,
    attention: createAttentionService({
      repo,
      ownerSub,
      ownsApproval: async () => false,
      ownsAgent: async (agentId) => owned.includes(agentId),
      ownedAgentIds: async () => [],
      pinnedKeys: async () => new Set(),
      defaultModelNotices: async () => [],
      outageAlerts: async () => [],
      costReviews: async () => [],
      log: () => {},
    }),
  };
}

describe("attention.sessionsForAgent service", () => {
  // TEST_SCENARIO: the service reads only the rows filed under the caller for that agent.
  it("reads the caller's own rows for that agent", async () => {
    const { attention, listForOwnerAgent } = service("owner-1", ["agent-a"]);
    expect(await attention.sessionsForAgent("agent-a")).toEqual([
      {
        agentId: "agent-a",
        sessionId: "s1",
        mode: "chat",
        type: "regular",
        title: "title s1",
        scheduleId: null,
        threadTs: null,
        harness: null,
        createdAt: "2026-10-01T10:00:00.000Z",
        activityAt: "2026-10-02T10:00:00.000Z",
        seenAt: null,
        working: true,
        failed: false,
        promptedAt: null,
      },
    ]);
    expect(listForOwnerAgent.mock.calls[0]?.slice(0, 2)).toEqual([
      "owner-1",
      "agent-a",
    ]);
  });

  // TEST_SCENARIO: an agent the caller does not own answers no rows, and the repository is never read.
  it("answers nothing for an agent the caller does not own", async () => {
    const { attention, listForOwnerAgent } = service("owner-1", ["agent-b"]);
    expect(await attention.sessionsForAgent("agent-a")).toEqual([]);
    expect(listForOwnerAgent).not.toHaveBeenCalled();
  });
});

function caller(user: Authenticated) {
  const attention = { sessionsForAgent: vi.fn(async () => []) };
  const ctx = callerContext({ attention }, user);
  markTermsProven(ctx);
  return { caller: appRouter.createCaller(ctx), attention };
}

describe("attention.sessionsForAgent router", () => {
  // TEST_SCENARIO: a key bound to another agent proves that agent, which holds no role on agent-a: the read answers not found before the service is reached.
  it("answers not found to a key bound to another agent", async () => {
    const { caller: c, attention } = caller(
      agentKeyCaller("agent-b", ROLES.agent),
    );
    await expect(
      c.attention.sessionsForAgent({ agentId: "agent-a" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(attention.sessionsForAgent).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: an owner's key that holds no read of an agent's sessions is refused before the service is reached.
  it("refuses a key without an agent read scope", async () => {
    const { caller: c, attention } = caller(
      userKeyCaller(["credentials:read"]),
    );
    await expect(
      c.attention.sessionsForAgent({ agentId: "agent-a" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(attention.sessionsForAgent).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a key bound to agent-a reads agent-a's rows.
  it("serves the key's own agent", async () => {
    const { caller: c, attention } = caller(
      agentKeyCaller("agent-a", ROLES.agent),
    );
    await c.attention.sessionsForAgent({ agentId: "agent-a" });
    expect(attention.sessionsForAgent).toHaveBeenCalledWith("agent-a");
  });
});
