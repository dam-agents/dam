import type { CarriedAttachment } from "../../modules/channels/services/worker-contract.js";
import { describe, it, expect, vi } from "vitest";
import { ChannelType } from "api-server-api";
import { createBusRpc } from "../../core/bus-rpc.js";
import {
  NotSentError,
  type RedisBus,
  type BusListener,
} from "../../core/redis-bus.js";
import {
  channelRpcRequestSchema,
  createChannelManager,
  slackEmailUserSchema,
  type ChannelRpcRequest,
} from "../../modules/channels/services/channel-manager.js";
import type { SlackEmailUser } from "../../modules/channels/infrastructure/slack-gateway.js";
import type { SlackWorker } from "../../modules/channels/infrastructure/slack.js";

function fakeBus(hold?: string): RedisBus & { release: () => void } {
  const listeners = new Map<string, Set<BusListener>>();
  const held: Array<() => void> = [];
  const publish = async (channel: string, payload: string) => {
    await Promise.resolve();
    const deliver = () => {
      for (const fn of listeners.get(channel) ?? []) fn(payload);
    };
    if (channel === hold) held.push(deliver);
    else deliver();
  };
  return {
    publish,
    publishNow: publish,
    release() {
      for (const deliver of held.splice(0)) deliver();
    },
    subscribe(channel, listener) {
      let set = listeners.get(channel);
      if (!set) listeners.set(channel, (set = new Set()));
      set.add(listener);
      return () => set!.delete(listener);
    },
    async close() {},
  };
}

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
  };
}

function fakeBlobs() {
  const store = new Map<string, Buffer>();
  return {
    store,
    handoff: {
      put: async (data: Buffer) => {
        const key = `blob:${store.size}`;
        store.set(key, data);
        return key;
      },
      take: async (key: string) => {
        const v = store.get(key) ?? null;
        store.delete(key);
        return v;
      },
    },
  };
}

describe("a send Slack refused, across replicas", () => {
  // TEST_SCENARIO: the leader's worker reports Slack's refusal, the reply schema carries it, and a reply nobody received stays a plain error.
  it("carries the refusal across, and keeps a lost reply plain", async () => {
    const bus = fakeBus();
    const leaderWorker = fakeSlackWorker();
    vi.mocked(leaderWorker.postMessage).mockResolvedValueOnce({
      error: "An API error occurred: missing_scope",
      refused: "missing_scope",
    });
    const leader = createChannelManager({
      slackWorker: leaderWorker,
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
      }),
      isLeader: () => true,
    });
    const follower = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
      }),
      isLeader: () => false,
    });
    await leader.bootstrap(new Map());
    expect(
      await follower.postMessage("agent-1", ChannelType.Slack, "hello"),
    ).toEqual({
      error: "An API error occurred: missing_scope",
      refused: "missing_scope",
    });

    // TEST_SCENARIO: a thread whose first post Slack refused keeps the refusal too (#6780).
    vi.mocked(leaderWorker.startThread).mockResolvedValueOnce({
      error: "An API error occurred: not_in_channel",
      refused: "not_in_channel",
    });
    expect(
      await follower.startThread("agent-1", ChannelType.Slack, {
        sessionId: "s-1",
        conversationId: "C-BOUND",
        text: "Which region?",
      }),
    ).toEqual({
      error: "An API error occurred: not_in_channel",
      refused: "not_in_channel",
    });

    // TEST_SCENARIO: a leader that never answers — the caller's own failure is not a refusal.
    const orphan = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus: fakeBus(),
        service: "channels",
        timeoutMs: 5,
      }),
      isLeader: () => false,
    });
    const lost = await orphan.postMessage(
      "agent-1",
      ChannelType.Slack,
      "hello",
    );
    expect(lost).toHaveProperty("error");
    expect("refused" in lost).toBe(false);

    await leader.stopAll();
    await follower.stopAll();
  });
});

describe("channel attachments across replicas", () => {
  it("delivers the bytes intact to the leader's worker", async () => {
    const bus = fakeBus();
    const blobs = fakeBlobs();
    const leaderWorker = fakeSlackWorker();

    const leader = createChannelManager({
      slackWorker: leaderWorker,
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
      }),
      blobs: blobs.handoff,
      isLeader: () => true,
    });
    const follower = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
      }),
      blobs: blobs.handoff,
      isLeader: () => false,
    });
    await leader.bootstrap(new Map());

    const data = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe]);
    const result = await follower.postMessage(
      "agent-1",
      ChannelType.Slack,
      "here",
      { attachment: { filename: "x.png", data } },
    );

    expect(result).toEqual({ ok: true });
    const passed = vi.mocked(leaderWorker.postMessage).mock.calls[0]![2]!
      .attachment as CarriedAttachment;
    expect(Buffer.isBuffer(passed.data)).toBe(true);
    expect([...passed.data]).toEqual([...data]);
    expect(passed.filename).toBe("x.png");
    expect(blobs.store.size).toBe(0);
  });

  it("a thread reply's attachment crosses to the leader the same way", async () => {
    const bus = fakeBus();
    const blobs = fakeBlobs();
    const leaderWorker = fakeSlackWorker();

    const leader = createChannelManager({
      slackWorker: leaderWorker,
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
      }),
      blobs: blobs.handoff,
      isLeader: () => true,
    });
    const follower = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
      }),
      blobs: blobs.handoff,
      isLeader: () => false,
    });
    await leader.bootstrap(new Map());

    const data = Buffer.from([1, 2, 3]);
    const result = await follower.reply("agent-1", ChannelType.Slack, {
      text: "attached",
      threadTs: "1.1",
      attachment: { filename: "x.txt", data },
    });

    expect(result).toEqual({ ok: true });
    const passed = vi.mocked(leaderWorker.reply).mock.calls[0]![1];
    expect(passed.threadTs).toBe("1.1");
    expect([...(passed.attachment as CarriedAttachment).data]).toEqual([
      ...data,
    ]);
    expect(blobs.store.size).toBe(0);

    await leader.stopAll();
    await follower.stopAll();
  });

  // TEST_SCENARIO: a file too large to carry crosses as its place in the Agent's home. Sending it takes longer than an ordinary call may, so the caller keeps waiting past the usual limit.
  it("passes a large file by reference and waits for it", async () => {
    vi.useFakeTimers();
    try {
      const bus = fakeBus();
      const leaderWorker = fakeSlackWorker();
      vi.mocked(leaderWorker.postMessage).mockImplementation(async () => {
        await new Promise((r) => setTimeout(r, 60_000));
        return { ok: true };
      });
      const rpc = () =>
        createBusRpc<ChannelRpcRequest, unknown>({ bus, service: "channels" });
      const leader = createChannelManager({
        slackWorker: leaderWorker,
        rpc: rpc(),
        isLeader: () => true,
      });
      const follower = createChannelManager({
        slackWorker: fakeSlackWorker(),
        rpc: rpc(),
        isLeader: () => false,
      });
      await leader.bootstrap(new Map());
      const attachment = {
        filename: "x.bin",
        file: { agentId: "agent-1", path: "work/x.bin", sizeBytes: 9e8 },
      };
      const posted = follower.postMessage("agent-1", ChannelType.Slack, "hi", {
        attachment,
      });
      await vi.advanceTimersByTimeAsync(61_000);
      expect(await posted).toEqual({ ok: true });
      expect(
        vi.mocked(leaderWorker.postMessage).mock.calls[0]![2],
      ).toMatchObject({ attachment });
      await leader.stopAll();
      await follower.stopAll();
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses rather than posting a message with the attachment silently missing", async () => {
    const bus = fakeBus();
    const blobs = fakeBlobs();
    const leaderWorker = fakeSlackWorker();

    const leader = createChannelManager({
      slackWorker: leaderWorker,
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
      }),
      blobs: blobs.handoff,
      isLeader: () => true,
    });
    const follower = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
      }),
      blobs: blobs.handoff,
      isLeader: () => false,
    });
    await leader.bootstrap(new Map());

    const original = blobs.handoff.take;
    blobs.handoff.take = async () => null;

    expect(
      await follower.postMessage("agent-1", ChannelType.Slack, "here", {
        attachment: { filename: "x.png", data: Buffer.from([1, 2, 3]) },
      }),
    ).toEqual({ error: expect.stringMatching(/attachment/i) });
    expect(leaderWorker.postMessage).not.toHaveBeenCalled();

    blobs.handoff.take = original;
    await leader.stopAll();
    await follower.stopAll();
  });
});

describe("channel outbound across replicas", () => {
  it("runs a request once when two replicas both serve", async () => {
    const bus = fakeBus();
    const workerA = fakeSlackWorker();
    const workerB = fakeSlackWorker();
    const claimed = new Set<string>();
    const claim = async (id: string) =>
      claimed.has(id) ? false : (claimed.add(id), true);

    const outgoing = createChannelManager({
      slackWorker: workerA,
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
        claim,
      }),
      isLeader: () => true,
    });
    const incoming = createChannelManager({
      slackWorker: workerB,
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
        claim,
      }),
      isLeader: () => true,
    });
    await outgoing.bootstrap(new Map());
    await incoming.bootstrap(new Map());

    const follower = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
        claim,
      }),
      isLeader: () => false,
    });

    await follower.postMessage("agent-1", ChannelType.Slack, "hello");

    const posts =
      vi.mocked(workerA.postMessage).mock.calls.length +
      vi.mocked(workerB.postMessage).mock.calls.length;
    expect(posts).toBe(1);

    await outgoing.stopAll();
    await incoming.stopAll();
    await follower.stopAll();
  });

  it("routes a follower's reply to the leader's worker", async () => {
    const bus = fakeBus();
    const leaderWorker = fakeSlackWorker();
    const followerWorker = fakeSlackWorker();

    const leader = createChannelManager({
      slackWorker: leaderWorker,
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
      }),
      isLeader: () => true,
    });
    const follower = createChannelManager({
      slackWorker: followerWorker,
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
      }),
      isLeader: () => false,
    });

    await leader.bootstrap(new Map());

    const result = await follower.reply("agent-1", ChannelType.Slack, {
      text: "hi",
    });

    expect(result).toEqual({ ok: true });
    expect(leaderWorker.reply).toHaveBeenCalledWith("agent-1", { text: "hi" });
    expect(followerWorker.reply).not.toHaveBeenCalled();

    await leader.stopAll();
    await follower.stopAll();
  });

  it("surfaces the leader's error to the caller instead of silently retrying", async () => {
    const bus = fakeBus();
    const leaderWorker = fakeSlackWorker();
    leaderWorker.react = vi.fn(async () => ({ error: "message not found" }));

    const leader = createChannelManager({
      slackWorker: leaderWorker,
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
      }),
      isLeader: () => true,
    });
    const follower = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
      }),
      isLeader: () => false,
    });
    await leader.bootstrap(new Map());

    expect(
      await follower.react("agent-1", ChannelType.Slack, { emoji: "eyes" }),
    ).toEqual({ error: "message not found" });

    await leader.stopAll();
    await follower.stopAll();
  });

  it("times out rather than hanging when no replica serves", async () => {
    const bus = fakeBus();
    const follower = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
        timeoutMs: 1_500,
      }),
      isLeader: () => false,
    });

    expect(
      await follower.postMessage("agent-1", ChannelType.Slack, "hi"),
    ).toEqual({ error: expect.stringMatching(/timed out/) });

    await follower.stopAll();
  });

  /**
   * TEST_SCENARIO: Redis can hand a request over after the caller gave up on
   * it. The leader must not start it then: a post the agent already reported as
   * failed must not reach Slack minutes later.
   */
  it("does not start a request that arrives after its deadline", async () => {
    const bus = fakeBus("rpc:channels");
    const leaderWorker = fakeSlackWorker();
    const rpc = () =>
      createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
        timeoutMs: 1_200,
      });
    const leader = createChannelManager({
      slackWorker: leaderWorker,
      rpc: rpc(),
      isLeader: () => true,
    });
    const follower = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: rpc(),
      isLeader: () => false,
    });
    await leader.bootstrap(new Map());

    const post = follower.postMessage("agent-1", ChannelType.Slack, "hi");
    await new Promise((resolve) => setTimeout(resolve, 1_400));
    bus.release();

    expect(await post).toEqual({ error: expect.stringMatching(/timed out/) });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(leaderWorker.postMessage).not.toHaveBeenCalled();

    await leader.stopAll();
    await follower.stopAll();
  });

  /**
   * TEST_SCENARIO: The claim is a round trip to Redis and can take seconds. A
   * request that was live when it arrived but whose deadline passes while the
   * claim is in flight must still not start its handler.
   */
  it("does not start a request whose claim outlasts its deadline", async () => {
    const bus = fakeBus();
    const leaderWorker = fakeSlackWorker();
    const claimed = new Set<string>();
    const claim = async (id: string) => {
      await new Promise((resolve) => setTimeout(resolve, 1_400));
      const fresh = !claimed.has(id);
      claimed.add(id);
      return fresh;
    };
    const rpc = () =>
      createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
        timeoutMs: 1_200,
        claim,
      });
    const leader = createChannelManager({
      slackWorker: leaderWorker,
      rpc: rpc(),
      isLeader: () => true,
    });
    const follower = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: rpc(),
      isLeader: () => false,
    });
    await leader.bootstrap(new Map());

    expect(
      await follower.postMessage("agent-1", ChannelType.Slack, "hi"),
    ).toEqual({ error: expect.stringMatching(/timed out/) });

    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(claimed.size).toBe(1);
    expect(leaderWorker.postMessage).not.toHaveBeenCalled();

    await leader.stopAll();
    await follower.stopAll();
  });

  /**
   * TEST_SCENARIO: The client was not writable, so the request was never
   * written. That failure is certain, and the caller must hear it at once
   * rather than wait out the whole timeout.
   */
  it("fails the caller at once when the request was never written", async () => {
    const bus = fakeBus();
    bus.publishNow = async () => {
      throw new NotSentError(
        "Stream isn't writeable and enableOfflineQueue options is false",
      );
    };
    const follower = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
        timeoutMs: 1_500,
      }),
      isLeader: () => false,
    });

    const started = Date.now();
    expect(
      await follower.postMessage("agent-1", ChannelType.Slack, "hi"),
    ).toEqual({ error: expect.stringMatching(/not sent/) });
    expect(Date.now() - started).toBeLessThan(1_000);

    await follower.stopAll();
  });

  /**
   * TEST_SCENARIO: The PUBLISH may have reached Redis before the connection
   * dropped, so "the publish failed" does not prove the request is not
   * running. The caller keeps waiting for the reply and fails on its own
   * timeout, as before.
   */
  it("keeps waiting when the publish failure leaves delivery unknown", async () => {
    const bus = fakeBus();
    bus.publishNow = async () => {
      throw new Error("Reached the max retries per request limit (which is 0)");
    };
    const follower = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
        timeoutMs: 1_500,
      }),
      isLeader: () => false,
    });

    const started = performance.now();
    expect(
      await follower.postMessage("agent-1", ChannelType.Slack, "hi"),
    ).toEqual({ error: expect.stringMatching(/timed out/) });
    expect(performance.now() - started).toBeGreaterThanOrEqual(1_400);

    await follower.stopAll();
  });

  it("stops serving once the lease is lost", async () => {
    const bus = fakeBus();
    const leaderWorker = fakeSlackWorker();
    const rpc = createBusRpc<ChannelRpcRequest, unknown>({
      bus,
      service: "channels",
      timeoutMs: 1_500,
    });
    const leader = createChannelManager({
      slackWorker: leaderWorker,
      rpc,
      isLeader: () => true,
    });
    const follower = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
        timeoutMs: 1_500,
      }),
      isLeader: () => false,
    });

    await leader.bootstrap(new Map());
    await leader.standDown();

    expect(
      await follower.reply("agent-1", ChannelType.Slack, { text: "hi" }),
    ).toEqual({ error: expect.stringMatching(/timed out/) });
    expect(leaderWorker.reply).not.toHaveBeenCalled();

    await leader.stopAll();
    await follower.stopAll();
  });
});

describe("asking Slack which workspace sees a conversation", () => {
  /**
   * TEST_SCENARIO: the question reaches the replica that can actually ask it.
   * Only the lease holder opens the Slack socket, but a bind can be served by
   * any replica, so a follower has to forward the question rather than answer
   * from a connection it does not have.
   */
  it("forwards the question from a follower to the leader's worker", async () => {
    const bus = fakeBus();
    const leaderWorker = fakeSlackWorker();
    vi.mocked(leaderWorker.conversationStanding).mockResolvedValue("member");

    const leader = createChannelManager({
      slackWorker: leaderWorker,
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
      }),
      isLeader: () => true,
    });
    const followerWorker = fakeSlackWorker();
    const follower = createChannelManager({
      slackWorker: followerWorker,
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
      }),
      isLeader: () => false,
    });
    await leader.bootstrap(new Map());

    expect(await follower.slackConversationStanding("C-1", "T-1")).toBe(
      "member",
    );
    expect(leaderWorker.conversationStanding).toHaveBeenCalledWith(
      "C-1",
      "T-1",
    );
    expect(followerWorker.conversationStanding).not.toHaveBeenCalled();

    await leader.stopAll();
    await follower.stopAll();
  });

  /**
   * TEST_SCENARIO: with no leader to forward to, the question fails rather
   * than resolving. The caller reads a returned standing as Slack's own
   * answer about the conversation, so an inability to ask must not arrive
   * looking like "no workspace can see it" — that indicts a conversation id
   * that was never in question.
   */
  it("fails rather than answering when no leader can be reached", async () => {
    const bus = fakeBus();
    const leaderWorker = fakeSlackWorker();
    const leader = createChannelManager({
      slackWorker: leaderWorker,
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
      }),
      isLeader: () => true,
    });
    const follower = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
        timeoutMs: 1_500,
      }),
      isLeader: () => false,
    });

    await leader.bootstrap(new Map());
    await leader.standDown();

    await expect(
      follower.slackConversationStanding("C-1", "T-1"),
    ).rejects.toThrow();
    expect(leaderWorker.conversationStanding).not.toHaveBeenCalled();

    await leader.stopAll();
    await follower.stopAll();
  });
});

describe("platform notices across replicas", () => {
  // TEST_SCENARIO: Only the channel leader holds the Slack worker, so a notice raised on another replica must reach the leader's worker and return its count.
  it("a follower's notifyPerson runs on the leader's worker", async () => {
    const bus = fakeBus();
    const leaderWorker = fakeSlackWorker();
    const followerWorker = fakeSlackWorker();
    const rpc = () =>
      createBusRpc<ChannelRpcRequest, unknown>({ bus, service: "channels" });
    const leader = createChannelManager({
      slackWorker: leaderWorker,
      rpc: rpc(),
      isLeader: () => true,
    });
    const follower = createChannelManager({
      slackWorker: followerWorker,
      rpc: rpc(),
      isLeader: () => false,
    });
    await leader.bootstrap(new Map());

    expect(
      await follower.notifyPerson("kc|a", { slack: "storage is full" }),
    ).toEqual({
      sent: 1,
    });
    expect(leaderWorker.notifyPerson).toHaveBeenCalledWith(
      "kc|a",
      "storage is full",
    );
    expect(followerWorker.notifyPerson).not.toHaveBeenCalled();
  });
});

// TEST_OVERVIEW: the mailbox answer crosses the RPC between replicas, so its schema has to mirror the type field for field — a dropped field or a marker the schema refuses would turn usable evidence into a refusal on every replica that is not the leader.
describe("the mailbox answer over the RPC", () => {
  const everyField: SlackEmailUser = {
    id: "U0OWNER",
    teamId: "T0TEAM",
    enterpriseId: "E0ORG",
    enterpriseTeams: ["T0TEAM", "T0OTHER"],
    enterpriseIsGuest: false,
    email: "owner@example.com",
    deleted: false,
    isBot: false,
    isAppUser: false,
    isRestricted: false,
    isUltraRestricted: false,
    isStranger: false,
  };

  // TEST_SCENARIO: every field survives a round trip, including the organization's membership list and its guest marker.
  it("carries every field through a round trip", () => {
    expect(
      slackEmailUserSchema.parse(JSON.parse(JSON.stringify(everyField))),
    ).toEqual(everyField);
  });

  // TEST_SCENARIO: a marker Slack did not report is null, which the schema must accept rather than refuse.
  it("accepts an unreported stranger marker", () => {
    const unreported: SlackEmailUser = {
      ...everyField,
      enterpriseTeams: null,
      enterpriseIsGuest: null,
      isStranger: null,
    };
    expect(
      slackEmailUserSchema.parse(JSON.parse(JSON.stringify(unreported))),
    ).toEqual(unreported);
  });
});

describe("declarative RPC wire parity across replicas", () => {
  // TEST_SCENARIO: editPost stashes and restores its attachment through blob handoff identically to postMessage and reply.
  it("transfers an editPost attachment across replicas", async () => {
    const bus = fakeBus();
    const blobs = fakeBlobs();
    const leaderWorker = fakeSlackWorker();
    const rpc = () =>
      createBusRpc<ChannelRpcRequest, unknown>({ bus, service: "channels" });
    const leader = createChannelManager({
      slackWorker: leaderWorker,
      rpc: rpc(),
      blobs: blobs.handoff,
      isLeader: () => true,
    });
    const follower = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: rpc(),
      blobs: blobs.handoff,
      isLeader: () => false,
    });
    await leader.bootstrap(new Map());

    const data = Buffer.from([9, 8, 7]);
    expect(
      await follower.editPost("agent-1", ChannelType.Slack, {
        conversationId: "C1",
        messageId: "1.1",
        text: "edited",
        attachment: { filename: "edit.bin", data },
      }),
    ).toEqual({ ok: true });
    const passed = vi.mocked(leaderWorker.editPost).mock.calls[0]![1];
    expect([...(passed.attachment as CarriedAttachment).data]).toEqual([
      ...data,
    ]);
    expect(blobs.store.size).toBe(0);

    await leader.stopAll();
    await follower.stopAll();
  });

  // TEST_SCENARIO: resolveSlackConversationLabels uses the wire method name resolveConversationLabels, void methods resolve undefined after returning null on the wire, and fallback methods return empty lists when no leader answers.
  it("preserves wire method aliases, void replies, and error fallbacks", async () => {
    const bus = fakeBus();
    const leaderWorker = fakeSlackWorker();
    vi.mocked(leaderWorker.resolveConversationLabels).mockResolvedValueOnce([
      {
        channelId: "C1",
        teamId: "T1",
        label: { kind: "channel", name: "general" },
      },
    ]);
    const seenMethods: string[] = [];
    const spyingBus: RedisBus = {
      ...bus,
      publishNow: async (channel, payload) => {
        if (channel === "rpc:channels") {
          const parsed = JSON.parse(payload) as { body?: { method?: string } };
          if (parsed.body?.method) seenMethods.push(parsed.body.method);
        }
        return bus.publishNow(channel, payload);
      },
    };
    const leader = createChannelManager({
      slackWorker: leaderWorker,
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus: spyingBus,
        service: "channels",
      }),
      isLeader: () => true,
    });
    const follower = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus: spyingBus,
        service: "channels",
      }),
      isLeader: () => false,
    });
    const orphan = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus: fakeBus(),
        service: "channels",
        timeoutMs: 10,
      }),
      isLeader: () => false,
    });
    await leader.bootstrap(new Map());

    expect(
      await follower.resolveSlackConversationLabels([
        { channelId: "C1", teamId: "T1" },
      ]),
    ).toEqual([
      {
        channelId: "C1",
        teamId: "T1",
        label: { kind: "channel", name: "general" },
      },
    ]);
    expect(await follower.slackWelcome("agent-1", "T1", "D1")).toBeUndefined();
    expect(leaderWorker.welcomeDm).toHaveBeenCalledWith("agent-1", "T1", "D1");
    expect(seenMethods).toEqual(["resolveConversationLabels", "slackWelcome"]);

    expect(
      await orphan.resolveSlackConversationLabels([
        { channelId: "C1", teamId: "T1" },
      ]),
    ).toEqual([]);
    expect(
      await orphan.listConversations("agent-1", ChannelType.Slack),
    ).toEqual([]);
    await expect(orphan.slackWelcome("agent-1", "T1", "D1")).rejects.toThrow();

    await leader.stopAll();
    await follower.stopAll();
    await orphan.stopAll();
  });

  // TEST_SCENARIO: Rolling upgrades require every v0.3.5 wire method name to remain valid in channelRpcRequestSchema.
  it("accepts every v0.3.5 wire RPC method name", () => {
    const expectedMethods = [
      "listConversations",
      "postMessage",
      "reply",
      "editPost",
      "react",
      "declineTurn",
      "handOffTurn",
      "describeUsers",
      "describeMessageReactions",
      "getMessageLink",
      "readThread",
      "readChannelHistory",
      "fetchAttachment",
      "startThread",
      "listThreads",
      "leaveThread",
      "resolveConversationLabels",
      "slackConversationStanding",
      "slackChannelChoices",
      "slackChannelMembership",
      "slackEmailUserByEmail",
      "slackOpenDirectMessage",
      "slackConversationInfo",
      "slackGrantedScopes",
      "placeOwnerRequest",
      "ownerRequestWaitChanged",
      "slackWelcome",
      "settleOwnerRequest",
      "ownerRequestSweep",
      "ownerRequestAgentDeleted",
      "notifyPerson",
    ];
    for (const method of expectedMethods) {
      expect(channelRpcRequestSchema.parse({ method, args: [] })).toEqual({
        method,
        args: [],
      });
    }
  });

  // TEST_SCENARIO: Serialized RPC wire frames for postMessage (with and without options/attachment), reply, and editPost must stay byte-for-byte compatible with v0.3.5 replicas, including the 4-element null-padded postMessage tuple.
  it("serializes exact wire payloads for postMessage, reply, and editPost", async () => {
    const bus = fakeBus();
    const blobs = fakeBlobs();
    const leaderWorker = fakeSlackWorker();
    const frames: unknown[] = [];
    const spyingBus: RedisBus = {
      ...bus,
      publishNow: async (channel, payload) => {
        if (channel === "rpc:channels") {
          frames.push((JSON.parse(payload) as { body: unknown }).body);
        }
        return bus.publishNow(channel, payload);
      },
    };
    const leader = createChannelManager({
      slackWorker: leaderWorker,
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus: spyingBus,
        service: "channels",
      }),
      blobs: blobs.handoff,
      isLeader: () => true,
    });
    const follower = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus: spyingBus,
        service: "channels",
      }),
      blobs: blobs.handoff,
      isLeader: () => false,
    });
    await leader.bootstrap(new Map());

    await follower.postMessage("a", ChannelType.Slack, "hi");
    await follower.postMessage("a", ChannelType.Slack, "with-file", {
      attachment: { filename: "x.txt", data: Buffer.from("abc") },
    });
    await follower.reply("a", ChannelType.Slack, {
      text: "r",
      threadTs: "1.1",
    });
    await follower.editPost("a", ChannelType.Slack, {
      conversationId: "C1",
      messageId: "1.1",
      text: "e",
    });

    expect(vi.mocked(leaderWorker.postMessage).mock.calls[0]).toEqual([
      "a",
      "hi",
      null,
    ]);
    expect(frames).toEqual([
      { method: "postMessage", args: ["a", "slack", "hi", null] },
      {
        method: "postMessage",
        args: [
          "a",
          "slack",
          "with-file",
          { attachment: { filename: "x.txt", dataKey: "blob:0" } },
        ],
      },
      {
        method: "reply",
        args: ["a", "slack", { text: "r", threadTs: "1.1" }],
      },
      {
        method: "editPost",
        args: [
          "a",
          "slack",
          { conversationId: "C1", messageId: "1.1", text: "e" },
        ],
      },
    ]);

    await leader.stopAll();
    await follower.stopAll();
  });

  // TEST_SCENARIO: A malformed RPC request with a missing or null reply or editPost payload must fail before reaching the worker.
  it("rejects missing or null reply and editPost payloads before calling the worker", async () => {
    const bus = fakeBus();
    const leaderWorker = fakeSlackWorker();
    const leader = createChannelManager({
      slackWorker: leaderWorker,
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus,
        service: "channels",
      }),
      isLeader: () => true,
    });
    const rawCaller = createBusRpc<ChannelRpcRequest, unknown>({
      bus,
      service: "channels",
    });
    await leader.bootstrap(new Map());

    await expect(
      rawCaller.call({ method: "reply", args: ["a", ChannelType.Slack] }),
    ).rejects.toThrow();
    await expect(
      rawCaller.call({
        method: "reply",
        args: ["a", ChannelType.Slack, null],
      }),
    ).rejects.toThrow();
    await expect(
      rawCaller.call({ method: "editPost", args: ["a", ChannelType.Slack] }),
    ).rejects.toThrow();
    await expect(
      rawCaller.call({
        method: "editPost",
        args: ["a", ChannelType.Slack, null],
      }),
    ).rejects.toThrow();

    expect(leaderWorker.reply).not.toHaveBeenCalled();
    expect(leaderWorker.editPost).not.toHaveBeenCalled();

    const sentFrames: unknown[] = [];
    const spyingBus: RedisBus = {
      ...bus,
      publishNow: async (channel, payload) => {
        if (channel === "rpc:channels") sentFrames.push(payload);
        return bus.publishNow(channel, payload);
      },
    };
    const follower = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus: spyingBus,
        service: "channels",
      }),
      isLeader: () => false,
    });
    await expect(
      (follower.reply as (...args: unknown[]) => Promise<unknown>)(
        "a",
        ChannelType.Slack,
      ),
    ).rejects.toThrow(TypeError);
    await expect(
      follower.reply("a", ChannelType.Slack, null as never),
    ).rejects.toThrow(TypeError);
    await expect(
      (follower.editPost as (...args: unknown[]) => Promise<unknown>)(
        "a",
        ChannelType.Slack,
      ),
    ).rejects.toThrow(TypeError);
    await expect(
      follower.editPost("a", ChannelType.Slack, null as never),
    ).rejects.toThrow(TypeError);
    expect(sentFrames).toEqual([]);

    rawCaller.close();
    await follower.stopAll();
    await leader.stopAll();
  });

  // TEST_SCENARIO: Passing a fixed-arity facade method as an Array.prototype.map callback must discard JS's extra (index, array) arguments so the leader's strict tuple schema still accepts the wire args.
  it("caps fixed-arity facade methods when used as callbacks", async () => {
    const bus = fakeBus();
    const leaderWorker = fakeSlackWorker();
    const frames: unknown[] = [];
    const spyingBus: RedisBus = {
      ...bus,
      publishNow: async (channel, payload) => {
        if (channel === "rpc:channels")
          frames.push((JSON.parse(payload) as { body: unknown }).body);
        return bus.publishNow(channel, payload);
      },
    };
    const leader = createChannelManager({
      slackWorker: leaderWorker,
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus: spyingBus,
        service: "channels",
      }),
      isLeader: () => true,
    });
    const follower = createChannelManager({
      slackWorker: fakeSlackWorker(),
      rpc: createBusRpc<ChannelRpcRequest, unknown>({
        bus: spyingBus,
        service: "channels",
      }),
      isLeader: () => false,
    });
    await leader.bootstrap(new Map());

    expect(await Promise.all(["id"].map(follower.placeOwnerRequest))).toEqual([
      { placed: 0 },
    ]);
    expect(frames).toEqual([{ method: "placeOwnerRequest", args: ["id"] }]);

    await follower.stopAll();
    await leader.stopAll();
  });
});
