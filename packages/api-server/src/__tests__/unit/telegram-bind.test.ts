import { createMemoryTtlStore } from "../../core/ttl-store.js";
import { describe, it, expect, vi } from "vitest";
import { configureLogger } from "../../core/logger.js";
import {
  executeTelegramBind,
  executeTelegramUnbind,
  type TelegramBindingPort,
} from "../../modules/agents/services/agents-service.js";
import { createFlowStore } from "../../modules/channels/infrastructure/bind-flow-store.js";
import type { TelegramPendingBind } from "../../modules/channels/infrastructure/telegram-flows.js";

configureLogger({ level: "error", write: () => {} });

const OWNER = "kc|owner-1";

async function harness(opts?: {
  owner?: string;
  conversationId?: string;
  boundTo?: string | null;
  bindOutcome?: "bound" | "conflict";
  racedTo?: string | null;
  postError?: string;
  restricted?: boolean;
}) {
  const store = createFlowStore<TelegramPendingBind>({
    now: () => 1_000,
    store: createMemoryTtlStore(600_000, () => 1_000),
  });
  const flowId = await store.create({
    conversationId: opts?.conversationId ?? "chat-42",
    telegramUserId: "tg-7",
    keycloakSub: OWNER,
    chatTitle: "Team chat",
  });

  let bound = false;
  const binding: TelegramBindingPort = {
    peekFlow: store.peek,
    consumeFlow: store.consume,
    findAgentByConversation: vi.fn(async () => {
      if (bound && opts?.bindOutcome === "conflict") {
        return opts.racedTo
          ? { agentId: opts.racedTo, authorizedBy: "x" }
          : null;
      }
      return opts?.boundTo
        ? { agentId: opts.boundTo, authorizedBy: "x" }
        : null;
    }),
    bind: vi.fn(async () => {
      bound = true;
      return opts?.bindOutcome ?? "bound";
    }),
    postMessage: vi.fn(async () =>
      opts?.postError ? { error: opts.postError } : { ok: true as const },
    ),
    listConversations: vi.fn(async () => []),
    unbind: vi.fn(async () => {}),
  };

  const run = executeTelegramBind({
    owner: opts?.owner === undefined ? OWNER : opts.owner,
    getAgent: async (id) =>
      id === "agent-1" ? { id: "agent-1", name: "my-agent" } : null,
    binding,
    isRestricted: async () => opts?.restricted === true,
  });

  return { run, store, flowId, binding };
}

describe("telegram bind flow", () => {
  it("binds, consumes the flow, posts confirmation, returns the chat title", async () => {
    const h = await harness();
    const res = await h.run("agent-1", h.flowId);
    expect(res).toEqual({ ok: true, value: { chatTitle: "Team chat" } });
    expect(h.binding.bind).toHaveBeenCalledWith("chat-42", "agent-1", OWNER);
    expect(await h.store.peek(h.flowId)).toBe(null);
    expect(h.binding.postMessage).toHaveBeenCalledWith(
      "agent-1",
      "chat-42",
      expect.stringContaining("my-agent"),
    );
  });

  /**
   * TEST_SCENARIO: A bind flow can carry a forum topic's id: `/bind` stored
   * one before a binding covered the whole chat. The binding it creates must
   * still be the chat's, since every lookup goes by the chat.
   */
  it("binds the chat when the flow carries a forum topic's id", async () => {
    const h = await harness({ conversationId: "telegram:-100777:99" });
    await h.run("agent-1", h.flowId);
    expect(h.binding.findAgentByConversation).toHaveBeenCalledWith(
      "telegram:-100777",
    );
    expect(h.binding.bind).toHaveBeenCalledWith(
      "telegram:-100777",
      "agent-1",
      OWNER,
    );
    expect(h.binding.postMessage).toHaveBeenCalledWith(
      "agent-1",
      "telegram:-100777",
      expect.stringContaining("my-agent"),
    );
  });

  /**
   * TEST_SCENARIO: A Restricted Agent is bound to no Telegram chat (#7610):
   * nothing there carries its owner's approval of what it posts.
   */
  it("refuses a Restricted Agent and binds nothing", async () => {
    const h = await harness({ restricted: true });
    const res = await h.run("agent-1", h.flowId);
    expect(res).toEqual({ ok: false, error: { type: "RestrictedAgentReach" } });
    expect(h.binding.bind).not.toHaveBeenCalled();
  });

  it("rejects an unknown flow id", async () => {
    const h = await harness();
    const res = await h.run("agent-1", "no-such-flow");
    expect(res).toEqual({ ok: false, error: { type: "FlowInvalid" } });
  });

  it("rejects a different signed-in user WITHOUT consuming the flow", async () => {
    const h = await harness({ owner: "kc|someone-else" });
    const res = await h.run("agent-1", h.flowId);
    expect(res).toEqual({ ok: false, error: { type: "FlowInvalid" } });
    expect(await h.store.peek(h.flowId)).not.toBe(null);
    expect(h.binding.bind).not.toHaveBeenCalled();
  });

  it("rejects an agent the caller does not own", async () => {
    const h = await harness();
    const res = await h.run("agent-of-someone-else", h.flowId);
    expect(res).toEqual({ ok: false, error: { type: "AgentNotFound" } });
  });

  it("CONFLICTs when the chat is bound to another agent, keeping the flow alive", async () => {
    const h = await harness({ boundTo: "agent-2" });
    const res = await h.run("agent-1", h.flowId);
    expect(res).toEqual({ ok: false, error: { type: "ChatAlreadyBound" } });
    expect(await h.store.peek(h.flowId)).not.toBe(null);
  });

  it("is idempotent when the chat is already bound to the same agent", async () => {
    const h = await harness({ boundTo: "agent-1" });
    const res = await h.run("agent-1", h.flowId);
    expect(res).toEqual({ ok: true, value: { chatTitle: "Team chat" } });
    expect(h.binding.bind).not.toHaveBeenCalled();
    expect(await h.store.peek(h.flowId)).toBe(null);
  });

  it("resolves a lost insert race by re-reading the binding", async () => {
    const won = await harness({ bindOutcome: "conflict", racedTo: "agent-1" });
    expect(await won.run("agent-1", won.flowId)).toEqual({
      ok: true,
      value: { chatTitle: "Team chat" },
    });

    const lost = await harness({ bindOutcome: "conflict", racedTo: "agent-9" });
    expect(await lost.run("agent-1", lost.flowId)).toEqual({
      ok: false,
      error: { type: "ChatAlreadyBound" },
    });
  });

  it("still succeeds when the in-chat confirmation fails", async () => {
    const h = await harness({ postError: "bot not running" });
    const res = await h.run("agent-1", h.flowId);
    expect(res).toEqual({ ok: true, value: { chatTitle: "Team chat" } });
  });
});

describe("telegram unbind (owner-side)", () => {
  async function unbindHarness(opts?: {
    boundTo?: string | null;
    postError?: string;
  }) {
    const h = await harness(opts);
    const run = executeTelegramUnbind({
      owner: OWNER,
      getAgent: async (id) =>
        id === "agent-1" ? { id: "agent-1", name: "my-agent" } : null,
      binding: h.binding,
    });
    return { ...h, run };
  }

  it("notifies the chat BEFORE unbinding, then removes the binding", async () => {
    const h = await unbindHarness({ boundTo: "agent-1" });
    const res = await h.run("agent-1", "chat-42");
    expect(res).toEqual({ ok: true, value: null });
    expect(h.binding.postMessage).toHaveBeenCalledWith(
      "agent-1",
      "chat-42",
      expect.stringContaining("disconnected"),
    );
    const postOrder = (h.binding.postMessage as ReturnType<typeof vi.fn>).mock
      .invocationCallOrder[0]!;
    const unbindOrder = (h.binding.unbind as ReturnType<typeof vi.fn>).mock
      .invocationCallOrder[0]!;
    expect(postOrder).toBeLessThan(unbindOrder);
  });

  it("rejects a conversation bound to a different agent", async () => {
    const h = await unbindHarness({ boundTo: "agent-9" });
    const res = await h.run("agent-1", "chat-42");
    expect(res).toEqual({ ok: false, error: { type: "ChatNotFound" } });
    expect(h.binding.unbind).not.toHaveBeenCalled();
  });

  it("rejects an unbound conversation", async () => {
    const h = await unbindHarness({ boundTo: null });
    const res = await h.run("agent-1", "chat-42");
    expect(res).toEqual({ ok: false, error: { type: "ChatNotFound" } });
  });

  it("still unbinds when the courtesy note fails", async () => {
    const h = await unbindHarness({
      boundTo: "agent-1",
      postError: "bot down",
    });
    const res = await h.run("agent-1", "chat-42");
    expect(res).toEqual({ ok: true, value: null });
    expect(h.binding.unbind).toHaveBeenCalledWith("chat-42");
  });
});
