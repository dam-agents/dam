import { describe, it, expect } from "vitest";
import type { ChannelConfig } from "api-server-api";
import { parseInfraAgent } from "../../modules/agents/infrastructure/agent-mappers.js";
import { ANN_RESTRICTED } from "../../modules/agents/infrastructure/labels.js";
import { configureLogger } from "../../core/logger.js";
import {
  stubAgentsService,
  unused,
  type AgentsDeps,
} from "../helpers/agents-service-stub.js";

/**
 * TEST_OVERVIEW: Where a Restricted Agent may be bound in Slack (#7610): only
 * in its owner's own 1:1 DM with the app, and nowhere else, not even
 * post-only. The mark of its parent counts as its own,
 * and a mark that cannot be read counts as restricted. An Agent without the
 * mark binds as before. It takes no whispers either.
 */

configureLogger({ level: "error", write: () => {} });

const OWNER = "kc|owner-1";

function harness(opts: {
  marked?: boolean;
  isRestricted?: (agentId: string) => Promise<boolean>;
  dmPartnerIsOwner?: boolean;
}) {
  const infra = parseInfraAgent({
    metadata: {
      name: "agent-1",
      labels: { "agent-platform.ai/owner": OWNER },
      annotations: opts.marked ? { [ANN_RESTRICTED]: "true" } : {},
    },
    spec: { name: "my-agent", image: "img:1" },
  });
  const written: ChannelConfig[] = [];
  const updates: unknown[] = [];

  const { agents } = stubAgentsService(undefined, {
    owner: OWNER,
    actor: OWNER,
    repo: unused<AgentsDeps["repo"]>({
      get: async () => infra,
      updateSpec: async (_id: string, _owner: unknown, patch: unknown) => {
        updates.push(patch);
        return infra;
      },
    }),
    unitOfWork: ((fn: (tx: unknown) => unknown) =>
      fn(unused())) as AgentsDeps["unitOfWork"],
    channelsTxRepo: {
      upsertChannel: async (
        _tx: unknown,
        _agentId: string,
        channel: ChannelConfig,
      ) => {
        written.push(channel);
      },
      listByAgent: async () => [],
      claimDefaultIfVacant: async () => false,
    },
    resolveSlackWorkspace: async () => ({ kind: "resolved", teamId: "T-1" }),
    findSlackBindings: async () => [],
    slackChannelMembership: async (sub: string, channelId: string) =>
      sub === OWNER &&
      (!channelId.startsWith("D") || opts.dmPartnerIsOwner !== false)
        ? { kind: "member" as const, slackUserId: "U-OWNER" }
        : { kind: "not-member" as const },
    ...(opts.isRestricted ? { isRestricted: opts.isRestricted } : {}),
  });

  return { agents, written, updates };
}

describe("binding a Restricted Agent in Slack", () => {
  /**
   * TEST_SCENARIO: A channel binding in normal or ambient mode lets anyone in
   * the channel drive the Agent, so it is refused and nothing is written.
   */
  it("refuses a channel binding people can talk to it through", async () => {
    const h = harness({ marked: true });

    const res = await h.agents.connectSlack("agent-1", "C-1", {
      ambient: true,
    });

    expect(res).toEqual({
      ok: false,
      error: { type: "RestrictedAgentReach" },
    });
    expect(h.written).toEqual([]);
  });

  /**
   * TEST_SCENARIO: Every post of a Restricted Agent outside its owner's DM
   * waits for the owner anyway, so a post-only binding would add nothing but
   * a place others reach it; it is refused too.
   */
  it("refuses a post-only channel binding too", async () => {
    const h = harness({ marked: true });

    const res = await h.agents.connectSlack("agent-1", "C-1", {
      postOnly: true,
    });

    expect(res).toEqual({
      ok: false,
      error: { type: "RestrictedAgentReach" },
    });
    expect(h.written).toEqual([]);
  });

  /**
   * TEST_SCENARIO: The owner's own DM with the app is where the owner talks
   * to the Agent, so it binds in any mode.
   */
  it("binds its owner's own DM", async () => {
    const h = harness({ marked: true });

    const res = await h.agents.connectSlack("agent-1", "D-1", {
      ambient: true,
    });

    expect(res.ok).toBe(true);
    expect(h.written).toEqual([expect.objectContaining({ ambient: true })]);
  });

  it("refuses someone else's DM", async () => {
    const h = harness({ marked: true, dmPartnerIsOwner: false });

    const res = await h.agents.connectSlack("agent-1", "D-2", {});

    expect(res.ok).toBe(false);
    expect(h.written).toEqual([]);
  });

  it("holds an unmarked sub-agent of a Restricted Agent to the rule", async () => {
    const h = harness({ isRestricted: async () => true });

    const res = await h.agents.connectSlack("agent-1", "C-1", {});

    expect(res.ok).toBe(false);
  });

  it("counts a mark it cannot read as restricted", async () => {
    const h = harness({
      isRestricted: async () => {
        throw new Error("store unreachable");
      },
    });

    const res = await h.agents.connectSlack("agent-1", "C-1", {});

    expect(res.ok).toBe(false);
  });

  it("binds an Agent without the mark as before", async () => {
    const h = harness({ isRestricted: async () => false });

    const res = await h.agents.connectSlack("agent-1", "C-1", {
      ambient: true,
    });

    expect(res.ok).toBe(true);
  });
});

describe("whispers to a Restricted Agent", () => {
  it("refuses to turn them on", async () => {
    const h = harness({ marked: true });

    await expect(
      h.agents.update({ id: "agent-1", whisper: true }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.updates).toEqual([]);
  });

  it("lets them be turned off", async () => {
    const h = harness({ marked: true });

    await h.agents.update({ id: "agent-1", whisper: false });

    expect(h.updates).toEqual([expect.objectContaining({ whispersOff: true })]);
  });
});
