import { createMemoryTtlStore } from "../../core/ttl-store.js";
import { describe, it, expect, vi } from "vitest";
import { configureLogger } from "../../core/logger.js";
import {
  executeSlackBind,
  type SlackBindingPort,
  type SlackConnectResult,
} from "../../modules/agents/services/agents-service.js";
import { createFlowStore } from "../../modules/channels/infrastructure/bind-flow-store.js";
import type { SlackPendingBind } from "../../modules/channels/infrastructure/slack-flows.js";

configureLogger({ level: "error", write: () => {} });

const OWNER = "kc|owner-1";

async function harness(opts?: {
  owner?: string;
  boundTo?: string | null;
  boundIn?: string;
  connectOk?: boolean;
  connectError?: SlackConnectResult & { ok: false };
  postError?: string;
  onboardDm?: boolean;
}) {
  const store = createFlowStore<SlackPendingBind>({
    now: () => 1_000,
    store: createMemoryTtlStore(600_000, () => 1_000),
  });
  const flowId = await store.create(
    opts?.onboardDm
      ? {
          slackChannelId: "D-7",
          teamId: "T-HERE",
          slackUserId: "U-7",
          keycloakSub: OWNER,
          onboard: true,
        }
      : {
          slackChannelId: "C-1",
          teamId: "T-HERE",
          slackUserId: "U-7",
          keycloakSub: OWNER,
          channelTitle: "general",
        },
  );

  const binding: SlackBindingPort = {
    peekFlow: store.peek,
    consumeFlow: store.consume,
    postMessage: vi.fn(async () =>
      opts?.postError ? { error: opts.postError } : { ok: true as const },
    ),
    isAssistant: async (id) => id === "agent-1",
    ownsSlackAccount: async () => false,
    welcome: vi.fn(async () => {}),
    brand: { name: "DAM", short: "dam" },
  };
  const findChannelBindings = vi.fn(async () =>
    opts?.boundTo
      ? [{ agentId: opts.boundTo, teamId: opts.boundIn ?? "T-HERE" }]
      : [],
  );
  const connectShared = vi.fn(async (): Promise<SlackConnectResult> => {
    if (opts?.connectError) return opts.connectError;
    return opts?.connectOk === false
      ? { ok: false, error: { type: "ChannelAlreadyBound" } }
      : { ok: true, value: { id: "agent-1" } as never };
  });

  const run = executeSlackBind({
    owner: opts?.owner === undefined ? OWNER : opts.owner,
    getAgent: async (id) =>
      id === "agent-1" ? { id: "agent-1", name: "my-agent" } : null,
    findChannelBindings,
    readDefault: async () =>
      opts?.boundTo
        ? { isDefault: false, defaultName: "agent-two" }
        : { isDefault: true },
    connectShared,
    binding,
  });

  return { run, store, flowId, binding, findChannelBindings, connectShared };
}

describe("slack bind flow", () => {
  // TEST_SCENARIO: a link minted in a DM by one of the owner's own linked Slack accounts, and opened by the owner, proves the DM is the owner's own, so the bind says so and the connect does not ask Slack whose DM it is (#7610).
  it("tells the connect a DM from the owner's own account is the owner's", async () => {
    const h = await harness({ onboardDm: true });
    h.binding.ownsSlackAccount = async () => true;
    await h.run("agent-1", h.flowId);
    expect(h.connectShared).toHaveBeenCalledWith(
      "agent-1",
      "D-7",
      "T-HERE",
      false,
      { slackUserId: "U-7", mintedAt: 1_000 },
      true,
    );
  });

  it("binds shared (ambient off), consumes the flow, posts a plain confirmation, returns the title", async () => {
    const h = await harness();
    const res = await h.run("agent-1", h.flowId);
    expect(res).toEqual({
      ok: true,
      value: { slackChannelId: "C-1", channelTitle: "general" },
    });
    expect(h.connectShared).toHaveBeenCalledWith(
      "agent-1",
      "C-1",
      "T-HERE",
      false,
      undefined,
      false,
    );
    expect(await h.store.peek(h.flowId)).toBe(null);
    const [, , text] = vi.mocked(h.binding.postMessage).mock.calls[0]!;
    expect(text).toContain("my-agent");
    expect(text).not.toContain("without being mentioned");
  });

  // TEST_SCENARIO: the person picked "It only posts here" on the bind page. The binding is made post-only from the start, so the channel is told only that the agent posts there, never that everyone can use it.
  it("binds post-only and tells the channel the agent only posts there", async () => {
    const h = await harness();
    const res = await h.run("agent-1", h.flowId, { postOnly: true });
    expect(res.ok).toBe(true);
    expect(h.connectShared).toHaveBeenCalledWith(
      "agent-1",
      "C-1",
      "T-HERE",
      true,
      undefined,
      false,
    );
    const [, , text] = vi.mocked(h.binding.postMessage).mock.calls[0]!;
    expect(text).toContain("can now post here");
    expect(text).toContain("messages here do not reach it");
    expect(text).not.toContain("Everyone here can use it");
  });

  it("rejects an unknown flow id", async () => {
    const h = await harness();
    expect(await h.run("agent-1", "no-such-flow")).toEqual({
      ok: false,
      error: { type: "FlowInvalid" },
    });
  });

  it("rejects a different signed-in user WITHOUT consuming the flow", async () => {
    const h = await harness({ owner: "kc|someone-else" });
    expect(await h.run("agent-1", h.flowId)).toEqual({
      ok: false,
      error: { type: "FlowInvalid" },
    });
    expect(await h.store.peek(h.flowId)).not.toBe(null);
    expect(h.connectShared).not.toHaveBeenCalled();
  });

  it("rejects an agent the caller does not own", async () => {
    const h = await harness();
    expect(await h.run("agent-of-someone-else", h.flowId)).toEqual({
      ok: false,
      error: { type: "AgentNotFound" },
    });
  });

  /**
   * TEST_SCENARIO: a channel may hold several agents, so joining one that
   * another agent already serves succeeds instead of being refused.
   */
  it("connects alongside an agent already in the channel", async () => {
    const h = await harness({ boundTo: "agent-2" });
    expect(await h.run("agent-1", h.flowId)).toEqual({
      ok: true,
      value: { slackChannelId: "C-1", channelTitle: "general" },
    });
    expect(h.connectShared).toHaveBeenCalledWith(
      "agent-1",
      "C-1",
      "T-HERE",
      false,
      undefined,
      false,
    );
    const [, , text] = vi.mocked(h.binding.postMessage).mock.calls[0]!;
    expect(text).toContain("Send `@DAM my-agent` to talk to it.");
    expect(text).toContain("goes to agent-two, the default agent here");
  });

  /**
   * TEST_SCENARIO: the same agent twice in one conversation is still refused —
   * that is what the remaining uniqueness rule protects.
   */
  it("refuses re-binding the SAME agent, keeping the flow alive", async () => {
    const h = await harness({ boundTo: "agent-1" });
    expect(await h.run("agent-1", h.flowId)).toEqual({
      ok: false,
      error: { type: "ChannelAlreadyBound" },
    });
    expect(h.connectShared).not.toHaveBeenCalled();
    expect(await h.store.peek(h.flowId)).not.toBe(null);
  });

  /**
   * TEST_SCENARIO: the existing binding names the conversation's workspace by
   * a different name than the flow does — the original workspace has two, and
   * a shared channel is one conversation however many workspaces see it — so
   * the guard must ignore the name. Comparing names here reads one workspace
   * as two: the guard goes dead, and the "successful" re-bind rewrites the
   * existing row, silently dropping its ambient flag.
   */
  it("refuses a re-bind whatever name the existing binding knows the workspace by", async () => {
    const h = await harness({ boundTo: "agent-1", boundIn: "" });
    expect(await h.run("agent-1", h.flowId)).toEqual({
      ok: false,
      error: { type: "ChannelAlreadyBound" },
    });
    expect(h.connectShared).not.toHaveBeenCalled();
  });

  it("maps a lost connect race to ChannelAlreadyBound", async () => {
    const h = await harness({ connectOk: false });
    expect(await h.run("agent-1", h.flowId)).toEqual({
      ok: false,
      error: { type: "ChannelAlreadyBound" },
    });
  });

  /**
   * TEST_SCENARIO: a connect that failed for a reason of its own. Every
   * failure used to be reported as ChannelAlreadyBound, so a workspace that
   * could not be worked out told the operator their agent was already
   * connected — a statement about a binding that did not exist, and one that
   * sends them looking in the wrong place. Unresolved and unreachable stay
   * apart too: reading them the same way tells an operator to distrust a
   * conversation that was right all along.
   */
  it("reports why a connect failed rather than calling everything a re-bind", async () => {
    const unresolved = await harness({
      connectError: { ok: false, error: { type: "WorkspaceUnresolved" } },
    });
    expect(await unresolved.run("agent-1", unresolved.flowId)).toEqual({
      ok: false,
      error: { type: "WorkspaceUnresolved" },
    });

    const unreachable = await harness({
      connectError: { ok: false, error: { type: "WorkspaceUnreachable" } },
    });
    expect(await unreachable.run("agent-1", unreachable.flowId)).toEqual({
      ok: false,
      error: { type: "WorkspaceUnreachable" },
    });

    const missing = await harness({
      connectError: { ok: false, error: { type: "AgentNotFound" } },
    });
    expect(await missing.run("agent-1", missing.flowId)).toEqual({
      ok: false,
      error: { type: "AgentNotFound" },
    });
  });

  // TEST_SCENARIO: a DM's "Get started" binds the DM and ends in the assistant's greeting there, not the connect notice; a greeting that fails leaves the binding standing.
  it("welcomes in the DM for an onboarding flow instead of posting the notice", async () => {
    const h = await harness({ onboardDm: true });
    expect(await h.run("agent-1", h.flowId)).toEqual({
      ok: true,
      value: { slackChannelId: "D-7", channelTitle: null },
    });
    expect(h.connectShared).toHaveBeenCalledWith(
      "agent-1",
      "D-7",
      "T-HERE",
      false,
      { slackUserId: "U-7", mintedAt: 1_000 },
      false,
    );
    expect(h.binding.welcome).toHaveBeenCalledWith("agent-1", "T-HERE", "D-7");
    expect(h.binding.postMessage).not.toHaveBeenCalled();

    const failing = await harness({ onboardDm: true });
    vi.mocked(failing.binding.welcome).mockRejectedValueOnce(
      new Error("slack down"),
    );
    expect(await failing.run("agent-1", failing.flowId)).toMatchObject({
      ok: true,
    });
  });

  /* TEST_SCENARIO: another Agent picked on a "Get started" link (the person had
   * no assistant) gets the ordinary notice, not the assistant's greeting, and the
   * bind names no Slack person — a pick is not the person's own way back, so it
   * clears no Disconnect mark and reopens no record. */
  it("posts the ordinary notice when the picked agent is not the assistant", async () => {
    const h = await harness({ onboardDm: true });
    h.binding.isAssistant = async () => false;
    expect(await h.run("agent-1", h.flowId)).toMatchObject({ ok: true });
    expect(h.binding.welcome).not.toHaveBeenCalled();
    expect(h.binding.postMessage).toHaveBeenCalled();
    /* UNIT_BOUNDARY_DESCRIPTION: the bind still names the person and the flow,
     * because whether the press is that person's own is decided inside the
     * transaction and not by which agent the page picked; the ordinary notice is
     * main's answer here, and the transaction leaves an unmarked bind alone. */
    expect(h.connectShared).toHaveBeenCalledWith(
      "agent-1",
      "D-7",
      "T-HERE",
      false,
      { slackUserId: "U-7", mintedAt: 1_000 },
      false,
    );
  });

  // TEST_SCENARIO: main's answer, unchanged — an assistant's post-only DM bind still greets and posts nothing else.
  it("keeps main's welcome for a post-only bind of the DM", async () => {
    const h = await harness({ onboardDm: true });
    expect(await h.run("agent-1", h.flowId, { postOnly: true })).toMatchObject({
      ok: true,
    });
    expect(h.connectShared).toHaveBeenCalledWith(
      "agent-1",
      "D-7",
      "T-HERE",
      true,
      { slackUserId: "U-7", mintedAt: 1_000 },
      false,
    );
    expect(h.binding.welcome).toHaveBeenCalledWith("agent-1", "T-HERE", "D-7");
    expect(h.binding.postMessage).not.toHaveBeenCalled();
  });

  /* TEST_SCENARIO: AC-49 — the bind hands its own transaction the press it may
   * undo, named by the moment the flow was minted; the transaction is what deletes
   * the mark, and only for the assistant. A bind that is not a "Get started" into
   * a DM hands nothing. */
  it("hands only the press its own transaction may undo", async () => {
    const h = await harness({ onboardDm: true });
    expect(await h.run("agent-1", h.flowId)).toMatchObject({ ok: true });
    expect(h.connectShared).toHaveBeenCalledWith(
      "agent-1",
      "D-7",
      "T-HERE",
      false,
      { slackUserId: "U-7", mintedAt: 1_000 },
      false,
    );
    expect(h.binding.welcome).toHaveBeenCalled();

    const channel = await harness();
    expect(await channel.run("agent-1", channel.flowId)).toMatchObject({
      ok: true,
    });
    expect(channel.connectShared).toHaveBeenCalledWith(
      "agent-1",
      "C-1",
      "T-HERE",
      false,
      undefined,
      false,
    );
  });

  // TEST_SCENARIO: an onboarding flow is still bound to the Slack person's own sign-in: another signed-in account cannot use it.
  it("refuses an onboarding flow to another signed-in account", async () => {
    const h = await harness({ onboardDm: true, owner: "kc|someone-else" });
    expect(await h.run("agent-1", h.flowId)).toEqual({
      ok: false,
      error: { type: "FlowInvalid" },
    });
    expect(h.binding.welcome).not.toHaveBeenCalled();
  });

  it("still succeeds when the in-chat confirmation fails", async () => {
    const h = await harness({ postError: "bot not running" });
    expect(await h.run("agent-1", h.flowId)).toEqual({
      ok: true,
      value: { slackChannelId: "C-1", channelTitle: "general" },
    });
  });
});
