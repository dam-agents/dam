import { describe, it, expect, vi } from "vitest";
import { ChannelType, type ChannelConfig } from "api-server-api";
import { createChannelManager } from "../../modules/channels/services/channel-manager.js";
import type { SlackWorker } from "../../modules/channels/infrastructure/slack.js";
import type { TelegramWorker } from "../../modules/channels/infrastructure/telegram.js";

function fakeSlackWorker(): SlackWorker {
  return {
    type: ChannelType.Slack,
    connect: vi.fn(async () => {}),
    conversationStanding: vi.fn(async () => "unknown" as const),
    channelChoices: vi.fn(async () => ({ linked: false as const })),
    channelMembership: vi.fn(async () => ({ kind: "unlinked" as const })),
    emailUserByEmail: vi.fn(async () => null),
    openDirectMessageWith: vi.fn(async () => ({ kind: "not-found" as const })),
    conversationInfoOf: vi.fn(async () => ({ kind: "not-found" as const })),
    grantedScopesOf: vi.fn(async () => null),
    notifyClosedBind: vi.fn(async () => {}),
    agentChanged: vi.fn(),
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    stopAll: vi.fn(async () => {}),
    listConversations: vi.fn(async () => []),
    postMessage: vi.fn(async () => ({ ok: true as const })),
    reply: vi.fn(async () => ({ ok: true as const })),
    editPost: vi.fn(async () => ({ ok: true as const })),
    react: vi.fn(async () => ({ ok: true as const })),
    declineTurn: vi.fn(async () => ({ ok: true as const })),
    handOffTurn: vi.fn(async () => ({ ok: true as const, agent: "other" })),
    describeUsers: vi.fn(async () => ({ users: [] })),
    describeMessageReactions: vi.fn(async () => ({
      reactions: [],
      conversationId: "C1",
      messageTs: "1.1",
    })),
    getMessageLink: vi.fn(async () => ({
      link: "https://example.slack.com/archives/C1/p11",
      conversationId: "C1",
      messageTs: "1.1",
    })),
    resolveConversationLabels: vi.fn(async () => []),
    readThread: vi.fn(async () => ({
      messages: [],
      conversationId: "C1",
      threadTs: "1.1",
      hasMore: false,
    })),
    readChannelHistory: vi.fn(async () => ({
      messages: [],
      conversationId: "C1",
      hasMore: false,
    })),
    startThread: vi.fn(async () => ({
      ok: true as const,
      conversationId: "C1",
      threadTs: "1.0",
    })),
    listThreads: vi.fn(async () => ({ threads: [] })),
    leaveThread: vi.fn(async () => ({ ok: true as const })),
    fetchAttachment: vi.fn(async () => ({
      path: "/home/agent/.uploads/C1/a-table.png",
      name: "table.png",
      size: 1,
      conversationId: "C1",
    })),
    notifyPerson: vi.fn(async () => ({ sent: 1 })),
    placeOwnerRequest: vi.fn(async () => ({ placed: 0 })),
    ownerRequestWaitChanged: vi.fn(async () => {}),
    welcomeDm: vi.fn(async () => {}),
    settleOwnerRequest: vi.fn(async () => {}),
    ownerRequestSweep: vi.fn(async () => {}),
    ownerRequestAgentDeleted: vi.fn(async () => {}),
    placeOwnerQuestion: vi.fn(async () => ({ placed: 0 })),
    settleOwnerQuestion: vi.fn(async () => {}),
    proposeChannelAgent: vi.fn(async () => ({
      ok: false as const,
      error: "not available",
    })),
    reportDmProposals: vi.fn(async () => {}),
    postNotice: vi.fn(async () => ({ ok: true as const })),
  };
}

function fakeTelegramWorker(): TelegramWorker {
  return {
    type: ChannelType.Telegram,
    start: vi.fn(async () => {}),
    stopAll: vi.fn(async () => {}),
    resolveIdentity: vi.fn(async () => {}),
    botUsername: vi.fn(() => null),
    listConversations: vi.fn(async () => []),
    postMessage: vi.fn(async () => ({ ok: true as const })),
    editPost: vi.fn(async () => ({ ok: true as const })),
    notifyPerson: vi.fn(async () => ({ sent: 0 })),
  };
}

describe("channel-manager bootstrap", () => {
  it("opens the Slack socket on startup even with no bindings", async () => {
    const slackWorker = fakeSlackWorker();
    const telegramWorker = fakeTelegramWorker();
    const manager = createChannelManager({ slackWorker, telegramWorker });

    await manager.bootstrap(new Map());

    expect(slackWorker.connect).toHaveBeenCalledTimes(1);
    expect(telegramWorker.start).toHaveBeenCalledTimes(1);
    expect(slackWorker.start).not.toHaveBeenCalled();

    await manager.stopAll();
  });

  it("connects, then registers per-Agent workers for channels bound at boot", async () => {
    const slackWorker = fakeSlackWorker();
    const manager = createChannelManager({ slackWorker });

    const channel: ChannelConfig = {
      type: ChannelType.Slack,
      slackChannelId: "C123",
    };
    await manager.bootstrap(new Map([["agent-1", [channel]]]));

    expect(slackWorker.connect).toHaveBeenCalledTimes(1);
    expect(slackWorker.start).toHaveBeenCalledWith("agent-1");

    await manager.stopAll();
  });

  it("boots cleanly when only Telegram is configured", async () => {
    const telegramWorker = fakeTelegramWorker();
    const manager = createChannelManager({ telegramWorker });

    await manager.bootstrap(new Map());

    expect(telegramWorker.start).toHaveBeenCalledTimes(1);

    await manager.stopAll();
  });

  it("keeps the lease and retries when the only transport fails", async () => {
    vi.useFakeTimers();
    const slackWorker = fakeSlackWorker();
    vi.mocked(slackWorker.connect)
      .mockRejectedValueOnce(new Error("slack is down"))
      .mockResolvedValueOnce(undefined);
    const manager = createChannelManager({ slackWorker });

    await expect(manager.bootstrap(new Map())).resolves.toBeUndefined();
    expect(slackWorker.connect).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(slackWorker.connect).toHaveBeenCalledTimes(2);

    await manager.stopAll();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(slackWorker.connect).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  // TEST_SCENARIO: a transport that fails to start reports its own line, and the manager writes only the transport and the retry, so whatever the failure says stays out of the log it repeats on every retry.
  it("writes a fixed line for a transport that failed to start", async () => {
    vi.useFakeTimers();
    const slackWorker = fakeSlackWorker();
    vi.mocked(slackWorker.connect).mockRejectedValue(
      new Error("provider-marker in a transport failure"),
    );
    const manager = createChannelManager({ slackWorker });
    const written: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });

    await expect(manager.bootstrap(new Map())).resolves.toBeUndefined();

    expect(written.join("")).toContain(
      "[channels] slack worker start failed, retrying in 60s",
    );
    expect(written.join("")).not.toContain("provider-marker");
    vi.restoreAllMocks();
    await manager.stopAll();
    vi.useRealTimers();
  });

  // TEST_SCENARIO: the stand-down lands while a transport start is still in flight. The ex-holder must not re-arm the retry timer afterwards — that timer would reconnect the Slack socket on a replica that no longer holds the lease, leaving the install with two consumers.
  it("does not re-arm the transport retry when the stand-down lands mid-start", async () => {
    vi.useFakeTimers();
    const slackWorker = fakeSlackWorker();
    let failConnect: (err: Error) => void = () => {};
    vi.mocked(slackWorker.connect).mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          failConnect = reject;
        }),
    );
    const manager = createChannelManager({ slackWorker });

    const booting = manager.bootstrap(new Map());
    await manager.standDown();
    failConnect(new Error("slack is down"));
    await booting;

    await vi.advanceTimersByTimeAsync(120_000);
    expect(slackWorker.connect).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  // TEST_SCENARIO: the stand-down lands while bootstrap is still walking its bindings. The remaining per-Agent starts must not run — each would re-create a gateway on the ex-leader after the workers were stopped.
  it("stops registering per-Agent workers when the stand-down lands mid-bootstrap", async () => {
    const slackWorker = fakeSlackWorker();
    let finishConnect: () => void = () => {};
    vi.mocked(slackWorker.connect).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishConnect = resolve;
        }),
    );
    const manager = createChannelManager({ slackWorker });

    const channel: ChannelConfig = {
      type: ChannelType.Slack,
      slackChannelId: "C123",
    };
    const booting = manager.bootstrap(
      new Map([
        ["agent-1", [channel]],
        ["agent-2", [channel]],
      ]),
    );
    await manager.standDown();
    finishConnect();
    await booting;

    expect(slackWorker.start).not.toHaveBeenCalled();
  });

  it("serves the transports that came up when one fails", async () => {
    vi.useFakeTimers();
    const slackWorker = fakeSlackWorker();
    const telegramWorker = fakeTelegramWorker();
    vi.mocked(telegramWorker.start).mockRejectedValue(new Error("no telegram"));
    const manager = createChannelManager({ slackWorker, telegramWorker });

    const channel: ChannelConfig = {
      type: ChannelType.Slack,
      slackChannelId: "C123",
    };
    await manager.bootstrap(new Map([["agent-1", [channel]]]));

    expect(slackWorker.start).toHaveBeenCalledWith("agent-1");

    await manager.stopAll();
    vi.useRealTimers();
  });
});

describe("channel-manager user lookup", () => {
  it("routes a lookup to the Slack worker", async () => {
    const slackWorker = fakeSlackWorker();
    const manager = createChannelManager({ slackWorker });

    await manager.describeUsers("agent-1", ChannelType.Slack, ["U1", "U2"]);

    expect(slackWorker.describeUsers).toHaveBeenCalledWith("agent-1", [
      "U1",
      "U2",
    ]);

    await manager.stopAll();
  });

  it("refuses on a channel whose worker has no directory", async () => {
    const telegramWorker = fakeTelegramWorker();
    const manager = createChannelManager({ telegramWorker });

    const result = await manager.describeUsers(
      "agent-1",
      ChannelType.Telegram,
      ["123456"],
    );

    expect(result).toEqual({
      error: "user lookup not supported on telegram",
    });

    await manager.stopAll();
  });
});

describe("channel-manager message reactions", () => {
  it("routes a lookup to the Slack worker", async () => {
    const slackWorker = fakeSlackWorker();
    const manager = createChannelManager({ slackWorker });

    await manager.describeMessageReactions("agent-1", ChannelType.Slack, {
      messageTs: "1.1",
    });

    expect(slackWorker.describeMessageReactions).toHaveBeenCalledWith(
      "agent-1",
      { messageTs: "1.1" },
    );

    await manager.stopAll();
  });

  it("refuses on a channel whose worker has no reaction lookup", async () => {
    const telegramWorker = fakeTelegramWorker();
    const manager = createChannelManager({ telegramWorker });

    const result = await manager.describeMessageReactions(
      "agent-1",
      ChannelType.Telegram,
      { messageTs: "1.1" },
    );

    expect(result).toEqual({
      error: "message reactions not supported on telegram",
    });

    await manager.stopAll();
  });
});
