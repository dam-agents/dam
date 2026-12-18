/**
 * TEST_OVERVIEW: The app opens and lists a page's conversations through the
 * artifact library. An open names the Session of a page, a name and the
 * owner on the Agent that published the page, or, when the conversation has
 * no message yet, the `session/new` the browser starts it with, which
 * always names its model; it never makes a Session itself. A Session is the
 * conversation only when the owner started it, whatever its key says. A
 * list names the page's conversations of its owner that hold a message,
 * newest first, each with the start of its first message as its title and
 * never a title the harness gave. Only the owner of an interactive page an Agent published
 * gets an answer that names a Session, on its latest version; everyone else
 * is refused with a reason the page can show. No feature switch decides it:
 * the app refuses by the feature and by how it rendered the page. Both wake a sleeping Agent, but not one a spend limit
 * holds, and both are in the security log with their outcome, never with
 * message text or a title.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  pageConversationKey,
  pageConversationNameSchema,
  type SessionPair,
} from "api-server-api";

import { viewerSessionKey } from "../../modules/artifact-library/domain/viewer-bridge.js";
import {
  createAgentSessionList,
  type AgentSessionList,
} from "../../modules/artifact-library/infrastructure/agent-session-list.js";
import { createPageConversationAgent } from "../../modules/artifact-library/infrastructure/page-conversation-agent.js";
import type { RunBoundary } from "../../modules/harness-config/domain/run-boundary.js";
import {
  createArtifactApiWorld,
  type ListedAgentSession,
  type PublishOptions,
} from "../helpers/artifact-api-world.js";

const name = (raw: string) => pageConversationNameSchema.parse(raw);

const securityLog = vi.hoisted(() => vi.fn());
vi.mock("../../core/security-log.js", () => ({ securityLog }));

const runtimeSessionList = vi.hoisted(() => vi.fn());
vi.mock("../../core/agent-service-client.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../core/agent-service-client.js")
  >()),
  agentServiceClient: () => ({
    sessions: { list: { query: runtimeSessionList } },
  }),
}));

beforeEach(() => securityLog.mockClear());

function conversationWorld(published: PublishOptions = {}) {
  const world = createArtifactApiWorld();
  const page = world.publish({ by: "agent-a", ...published });
  return { world, page };
}

function prompted(
  sessionId: string,
  key: string,
  change: Partial<ListedAgentSession> = {},
): ListedAgentSession {
  return {
    sessionId,
    type: "page_conversation",
    key,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:05.000Z",
    startedBy: "alice",
    title: "Is the board green?",
    ...change,
  };
}

describe("Page conversation — opening", () => {
  /**
   * TEST_SCENARIO: Alice opens "main" on her page for the first time. No
   * Session holds it yet, so the answer says how the browser starts it with
   * its first message: a Page Conversation keyed by the page, the name and
   * Alice, titled for the session list, on the agent's channel pair, which it
   * follows. The fake agent answers only a session list, so the open made no
   * Session.
   */
  it("should answer how to start a conversation that has no message yet", async () => {
    const { world, page } = conversationWorld();

    await expect(world.openConversation(page, "main")).resolves.toEqual({
      ok: true,
      agentId: "agent-a",
      sessionId: null,
      start: {
        platform: {
          type: "page_conversation",
          threadTs: `page-conversation:${page}:main:alice`,
          customTitle: "Dashboard · chat · main",
          follows: "channel",
          harness: "claude-code",
          provider: "provider-1",
          model: "channel-model",
        },
      },
    });
  });

  /**
   * TEST_SCENARIO: Alice comes back to "main" after she sent a message in
   * it. The answer names that Session, so the app follows it again.
   */
  it("should name the session of a conversation that holds a message", async () => {
    const { world, page } = conversationWorld();
    world
      .agent("agent-a")
      .holdSessions(
        prompted("s-main", pageConversationKey(page, name("main"), "alice")),
      );

    await expect(world.openConversation(page, "main")).resolves.toEqual({
      ok: true,
      agentId: "agent-a",
      sessionId: "s-main",
    });
  });

  /**
   * TEST_SCENARIO: a Session made for "main" has not had its first prompt
   * yet, even if the runtime already names Alice as its starter. Some
   * harnesses keep nothing for it, so it is not the conversation, and the
   * browser starts a new one.
   */
  it("should not name a session that never had a prompt", async () => {
    const { world, page } = conversationWorld();
    world.agent("agent-a").holdSessions(
      prompted("s-empty", pageConversationKey(page, name("main"), "alice"), {
        updatedAt: null,
      }),
    );

    await expect(world.openConversation(page, "main")).resolves.toMatchObject({
      ok: true,
      sessionId: null,
    });
  });

  /**
   * TEST_SCENARIO: the agent holds Sessions of another page, another name,
   * another person and of Alice's blind prompts with the name "main". None
   * of them is Alice's "main" on this page.
   */
  it("should never name a session of another page, name, person or kind", async () => {
    const { world, page } = conversationWorld();
    world.agent("agent-a").holdSessions(
      prompted("s-1", pageConversationKey("other-page", name("main"), "alice")),
      prompted("s-2", pageConversationKey(page, name("help"), "alice")),
      prompted("s-3", pageConversationKey(page, name("main"), "bob")),
      prompted("s-4", viewerSessionKey(page, "alice", "main"), {
        type: "artifact",
      }),
      prompted("s-5", pageConversationKey(page, name("main"), "alice"), {
        type: "artifact",
      }),
    );

    await expect(world.openConversation(page, "main")).resolves.toMatchObject({
      ok: true,
      sessionId: null,
    });
  });

  /**
   * TEST_SCENARIO: Bob edits Alice's shared agent and made a Session of the
   * Page Conversation type that spells the key of Alice's "main". Alice did
   * not start it, so her page never reads it, and the browser starts her own.
   */
  it("should never name a session that someone else started with the key", async () => {
    const { world, page } = conversationWorld();
    world.agent("agent-a").holdSessions(
      prompted("s-planted", pageConversationKey(page, name("main"), "alice"), {
        startedBy: "bob",
      }),
    );

    await expect(world.openConversation(page, "main")).resolves.toMatchObject({
      ok: true,
      sessionId: null,
    });
    await expect(world.listConversations(page)).resolves.toMatchObject({
      ok: true,
      conversations: [],
    });
  });

  /**
   * TEST_SCENARIO: the page also sends a blind prompt with the conversation
   * "main". It goes to a Session of its own, with a key no Page Conversation
   * has.
   */
  it("should keep a blind prompt of the same name out of the conversation", async () => {
    const { world, page } = conversationWorld();
    const opened = await world.openConversation(page, "main");
    await world.prompt(page, "Refresh", {}, "main");

    expect(opened).toMatchObject({ ok: true, sessionId: null });
    const start = opened.ok && opened.sessionId === null ? opened.start : null;
    expect(start?.platform.threadTs).toBe(
      pageConversationKey(page, name("main"), "alice"),
    );
    expect(world.prompts()[0]!.sessionKey).not.toBe(start?.platform.threadTs);
  });

  /**
   * TEST_SCENARIO: Alice picked a model for the page. The conversation
   * starts on that pick as its own pair, which follows no default.
   */
  it("should start on the page's own pick", async () => {
    const { world, page } = conversationWorld();
    world.pickModel(page, {
      pair: { harness: "codex", provider: "provider-2", model: "p/gpt" },
    });

    const opened = await world.openConversation(page, "main");

    expect(opened).toMatchObject({ ok: true, sessionId: null });
    const start = opened.ok && opened.sessionId === null ? opened.start : null;
    expect(start?.platform).toEqual({
      type: "page_conversation",
      threadTs: pageConversationKey(page, name("main"), "alice"),
      customTitle: "Dashboard · chat · main",
      harness: "codex",
      provider: "provider-2",
      model: "p/gpt",
    });
  });

  /**
   * TEST_SCENARIO: the channel pair needs run settings, such as a native
   * subagent's model. The start carries them as a run on that pair takes
   * them, so the browser's `session/new` is a fully settled run.
   */
  it("should carry the run settings of the channel pair", async () => {
    const { world, page } = conversationWorld();
    world.settleSettings({ "subagent-model": "small" });

    const opened = await world.openConversation(page, "main");

    expect(opened).toMatchObject({
      start: {
        platform: {
          follows: "channel",
          model: "channel-model",
          settings: { "subagent-model": "small" },
        },
      },
    });
  });

  /**
   * TEST_SCENARIO: the agent's runtime routes no Session Pairs. The start
   * names no pair, and the chat relay fills none in either, so the runtime
   * decides as it does for a chat.
   */
  it("should name no pair when the runtime routes none", async () => {
    const { world, page } = conversationWorld();
    world.setChannelPair(undefined);

    const opened = await world.openConversation(page, "main");

    const start = opened.ok && opened.sessionId === null ? opened.start : null;
    expect(start?.platform).toEqual({
      type: "page_conversation",
      threadTs: pageConversationKey(page, name("main"), "alice"),
      customTitle: "Dashboard · chat · main",
    });
  });

  /**
   * TEST_SCENARIO: the channel pair names no model, because the runtime
   * picks one, and a provider has listed models. The start names the model
   * the runtime would pick, so the chat relay never puts the chat default in
   * its place.
   */
  it("should name the automatic model of a pair that names none", async () => {
    const { world, page } = conversationWorld();
    world.setChannelPair({
      harness: "claude-code",
      provider: "provider-1",
      model: null,
    });
    world.listModels({ provider: "provider-1", model: "auto-model" });

    const opened = await world.openConversation(page, "main");

    expect(opened).toMatchObject({
      start: {
        platform: {
          follows: "channel",
          harness: "claude-code",
          provider: "provider-1",
          model: "auto-model",
        },
      },
    });
  });

  /**
   * TEST_SCENARIO: Alice's pick for the page names no model either. Its
   * Session starts on the automatic model of her pick, as its own pair.
   */
  it("should name the automatic model of a page pick that names none", async () => {
    const { world, page } = conversationWorld();
    world.pickModel(page, {
      pair: { harness: "codex", provider: "provider-2", model: null },
    });
    world.listModels({ provider: "provider-2", model: "auto-gpt" });

    const opened = await world.openConversation(page, "main");

    const start = opened.ok && opened.sessionId === null ? opened.start : null;
    expect(start?.platform).toEqual({
      type: "page_conversation",
      threadTs: pageConversationKey(page, name("main"), "alice"),
      customTitle: "Dashboard · chat · main",
      harness: "codex",
      provider: "provider-2",
      model: "auto-gpt",
    });
  });

  /**
   * TEST_SCENARIO: no model can be named: no provider the agent holds can
   * run its harness, or the pair names no model and no provider has listed
   * one yet. The open is refused, so the chat default never starts the
   * conversation.
   */
  it.each([
    ["no provider can run the harness", null],
    [
      "nothing is listed for a pair with no model",
      { harness: "claude-code", provider: "provider-1", model: null },
    ],
  ] as const)("should refuse when %s", async (_case, pair) => {
    const { world, page } = conversationWorld();
    world.setChannelPair(pair);

    await expect(world.openConversation(page, "main")).resolves.toEqual({
      ok: false,
      reason: "profile-unavailable",
    });
  });
});

describe("Page conversation — who may open one", () => {
  /**
   * TEST_SCENARIO: only Alice's own interactive html page that an agent
   * published opens a conversation, and only for a key bound to its agent.
   * Everything else gets `invalid-request`, the same as a page that is not
   * there, before the agent is woken.
   */
  it.each<[string, PublishOptions, { keyBoundTo?: readonly string[] }]>([
    ["not interactive", { interactive: false }, {}],
    ["not an html page", { kind: "markdown" }, {}],
    ["uploaded by the user", { by: null }, {}],
    ["owned by someone else", { owner: "bob" }, {}],
    [
      "reached by a key bound to another agent",
      {},
      { keyBoundTo: ["agent-b"] },
    ],
  ])("should refuse a page that is %s", async (_case, published, caller) => {
    const { world, page } = conversationWorld(published);
    world.agent("agent-a").hibernate();

    await expect(world.openConversation(page, "main", caller)).resolves.toEqual(
      { ok: false, reason: "invalid-request" },
    );
    await expect(world.listConversations(page, caller)).resolves.toEqual({
      ok: false,
      reason: "invalid-request",
    });
    expect(world.agent("agent-a").isAwake()).toBe(false);
  });

  /**
   * TEST_SCENARIO: Bob's page has an old version and a disabled agent.
   * Alice, who is not its owner, learns none of that: she gets the same
   * refusal as for a page that is not there.
   */
  it("should tell a caller who is not the owner nothing more", async () => {
    const world = createArtifactApiWorld();
    const page = world.publish({ by: "agent-a", owner: "bob" });
    world.publishVersion(page);
    world.agent("agent-a").be("disabled");

    await expect(world.openConversation(page, "main", {}, 1)).resolves.toEqual({
      ok: false,
      reason: "invalid-request",
    });
  });

  /**
   * TEST_SCENARIO: Ben edits Alice's agent. Today his call runs in his own
   * account and finds no page; a procedure decided on the agent would run it
   * in Alice's account, as every editor's change runs. Even there he is not
   * the page's owner, so he is refused an open and a list of her chat, the
   * agent is not woken, and the record names Ben.
   */
  it("should refuse an editor whose call runs in the owner's account", async () => {
    const { world, page } = conversationWorld();
    world
      .agent("agent-a")
      .hibernate()
      .holdSessions(
        prompted("s-main", pageConversationKey(page, name("main"), "alice")),
      );
    const ben = { as: "ben", inAccountOf: "alice" };

    await expect(world.openConversation(page, "main", ben)).resolves.toEqual({
      ok: false,
      reason: "invalid-request",
    });
    await expect(world.listConversations(page, ben)).resolves.toEqual({
      ok: false,
      reason: "invalid-request",
    });
    expect(world.agent("agent-a").isAwake()).toBe(false);
    expect(
      securityLog.mock.calls.map(([, event, fields]) => [event, fields.actor]),
    ).toEqual([
      ["artifact.conversation_open", "ben"],
      ["artifact.conversation_list", "ben"],
    ]);
    await expect(
      world.openConversation(page, "main", { inAccountOf: "alice" }),
    ).resolves.toMatchObject({ ok: true, sessionId: "s-main" });
  });

  /**
   * TEST_SCENARIO: Alice opens a past version of her page. Chat belongs to
   * the latest version, so the past one is refused, for an open and a list;
   * the latest opens.
   */
  it("should refuse a past version", async () => {
    const { world, page } = conversationWorld();
    world.publishVersion(page);

    await expect(world.openConversation(page, "main", {}, 1)).resolves.toEqual({
      ok: false,
      reason: "past-version",
    });
    await expect(world.listConversations(page, {}, 1)).resolves.toEqual({
      ok: false,
      reason: "past-version",
    });
    await expect(
      world.openConversation(page, "main", {}, 2),
    ).resolves.toMatchObject({ ok: true });
    await expect(world.listConversations(page, {}, 2)).resolves.toMatchObject({
      ok: true,
    });
  });

  /**
   * TEST_SCENARIO: the page's agent is disabled or deleted. Its page is a
   * snapshot then, so no conversation opens.
   */
  it.each(["disabled", "deleted"] as const)(
    "should refuse a page whose agent is %s",
    async (state) => {
      const { world, page } = conversationWorld();
      world.agent("agent-a").be(state);

      await expect(world.openConversation(page, "main")).resolves.toEqual({
        ok: false,
        reason: "agent-gone",
      });
      await expect(world.listConversations(page)).resolves.toEqual({
        ok: false,
        reason: "agent-gone",
      });
    },
  );

  /**
   * TEST_SCENARIO: the agent is at its spend limit. A reply could not run,
   * so the agent is not woken, for an open or a list, and Alice is told why.
   */
  it("should refuse at a spend limit without waking the agent", async () => {
    const { world, page } = conversationWorld();
    world.agent("agent-a").hibernate().reachSpendLimit();

    await expect(world.openConversation(page, "main")).resolves.toEqual({
      ok: false,
      reason: "spend-limit",
    });
    await expect(world.listConversations(page)).resolves.toEqual({
      ok: false,
      reason: "spend-limit",
    });
    expect(world.agent("agent-a").isAwake()).toBe(false);
  });

  /**
   * TEST_SCENARIO: the profile Alice picked for the page cannot run on the
   * agent. The open is refused with its reason before the agent wakes, as a
   * page's prompt is.
   */
  it("should refuse a page whose profile cannot run, without waking the agent", async () => {
    const { world, page } = conversationWorld();
    world.agent("agent-a").hibernate();
    world.pickModel(page, {
      refused: { profile: "Fast", detail: "no such provider" },
    });

    await expect(world.openConversation(page, "main")).resolves.toEqual({
      ok: false,
      reason: "profile-unavailable",
    });
    expect(world.agent("agent-a").isAwake()).toBe(false);
  });

  /**
   * TEST_SCENARIO: the agent does not wake, or wakes and does not answer
   * the session list. The page is told the agent cannot be reached.
   */
  it("should report an agent that cannot be reached", async () => {
    const asleep = conversationWorld();
    asleep.world.agent("agent-a").failToWake();
    const silent = conversationWorld();
    silent.world.agent("agent-a").failToListSessions();

    for (const { world, page } of [asleep, silent]) {
      await expect(world.openConversation(page, "main")).resolves.toEqual({
        ok: false,
        reason: "agent-unreachable",
      });
      await expect(world.listConversations(page)).resolves.toEqual({
        ok: false,
        reason: "agent-unreachable",
      });
    }
  });
});

describe("Page conversation — waking", () => {
  /**
   * TEST_SCENARIO: the agent sleeps when Alice opens her page. The history
   * lives in the agent's machine, so both an open and a list wake it.
   */
  it.each(["open", "list"] as const)(
    "should wake a sleeping agent to %s",
    async (call) => {
      const { world, page } = conversationWorld();
      world.agent("agent-a").hibernate();

      const answer =
        call === "open"
          ? await world.openConversation(page, "main")
          : await world.listConversations(page);

      expect(answer).toMatchObject({ ok: true });
      expect(world.agent("agent-a").isAwake()).toBe(true);
    },
  );
});

describe("Page conversation — listing", () => {
  /**
   * TEST_SCENARIO: the agent holds Alice's conversations of this page, one
   * with no message yet, one of another page and one of Bob's. The list
   * names only Alice's conversations of this page that hold a message,
   * newest first.
   */
  it("should list only the page's conversations of its owner, newest first", async () => {
    const { world, page } = conversationWorld();
    world.agent("agent-a").holdSessions(
      prompted("s-main", pageConversationKey(page, name("main"), "alice"), {
        updatedAt: "2026-12-01T10:00:00.000Z",
      }),
      prompted("s-help", pageConversationKey(page, name("help"), "alice"), {
        updatedAt: "2026-12-02T10:00:00.000Z",
        title: "Why is the deploy red?",
      }),
      prompted("s-empty", pageConversationKey(page, name("empty"), "alice"), {
        updatedAt: null,
        startedBy: null,
        title: null,
      }),
      prompted("s-other", pageConversationKey("other", name("main"), "alice")),
      prompted("s-bob", pageConversationKey(page, name("bobs"), "bob"), {
        startedBy: "bob",
      }),
    );

    await expect(world.listConversations(page)).resolves.toEqual({
      ok: true,
      agentId: "agent-a",
      conversations: [
        {
          name: "help",
          sessionId: "s-help",
          updatedAt: "2026-12-02T10:00:00.000Z",
          title: "Why is the deploy red?",
        },
        {
          name: "main",
          sessionId: "s-main",
          updatedAt: "2026-12-01T10:00:00.000Z",
          title: "Is the board green?",
        },
      ],
    });
  });

  /**
   * TEST_SCENARIO: Alice's agent runs a runtime too old to give a Session's
   * first message as a title. Her page still lists the conversation, with no
   * title, so the page can show its time instead.
   */
  it("should list a conversation with no title from an older runtime", async () => {
    const { world, page } = conversationWorld();
    world.agent("agent-a").holdSessions(
      prompted("s-main", pageConversationKey(page, name("a1b2"), "alice"), {
        title: null,
      }),
    );

    await expect(world.listConversations(page)).resolves.toMatchObject({
      ok: true,
      conversations: [{ name: "a1b2", sessionId: "s-main", title: null }],
    });
  });
});

describe("Page conversation — the security log", () => {
  /**
   * TEST_SCENARIO: every open and every list is recorded under the caller,
   * with the page, its agent and the conversation's name, allowed or
   * refused with its reason. An open carries no message text, and the
   * record holds nothing else.
   */
  it("should record every open and list, allowed or refused", async () => {
    const { world, page } = conversationWorld();
    await world.openConversation(page, "main");
    await world.listConversations(page);
    world.publishVersion(page);
    await world.openConversation(page, "main", {}, 1);

    expect(securityLog.mock.calls).toEqual([
      [
        "info",
        "artifact.conversation_open",
        {
          category: "authz",
          actor: "alice",
          actorKind: "user",
          surface: "ui",
          decision: "allow",
          target: page,
          agentId: "agent-a",
          detail: { conversation: "main" },
        },
      ],
      [
        "info",
        "artifact.conversation_list",
        {
          category: "authz",
          actor: "alice",
          actorKind: "user",
          surface: "ui",
          decision: "allow",
          target: page,
          agentId: "agent-a",
        },
      ],
      [
        "warn",
        "artifact.conversation_open",
        {
          category: "authz",
          actor: "alice",
          actorKind: "user",
          surface: "ui",
          decision: "deny",
          target: page,
          agentId: "agent-a",
          reason: "past-version",
          detail: { conversation: "main" },
        },
      ],
    ]);
  });

  /**
   * TEST_SCENARIO: the open passes the page's checks, then the agent turns
   * out to be at its spend limit, or out of reach. The record holds the
   * refusal the page gets, not an allow.
   */
  it("should record a refusal that comes after the page's checks", async () => {
    const { world, page } = conversationWorld();
    world.agent("agent-a").reachSpendLimit();
    await world.openConversation(page, "main");
    await world.listConversations(page);

    expect(
      securityLog.mock.calls.map(([level, event, fields]) => [
        level,
        event,
        fields.decision,
        fields.reason,
      ]),
    ).toEqual([
      ["warn", "artifact.conversation_open", "deny", "spend-limit"],
      ["warn", "artifact.conversation_list", "deny", "spend-limit"],
    ]);
  });

  /**
   * TEST_SCENARIO: Alice lists her page's conversations, and one has the
   * start of her first message as its title. The title is message text, so
   * the record of the list holds no title and no other entry of the list.
   */
  it("should never record a conversation's title", async () => {
    const { world, page } = conversationWorld();
    world.agent("agent-a").holdSessions(
      prompted("s-main", pageConversationKey(page, name("main"), "alice"), {
        title: "Move the payroll to Friday",
      }),
    );
    await expect(world.listConversations(page)).resolves.toMatchObject({
      conversations: [{ title: "Move the payroll to Friday" }],
    });

    expect(securityLog).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(securityLog.mock.calls)).not.toContain("payroll");
    expect(securityLog.mock.calls[0]?.[2]).not.toHaveProperty("detail");
  });

  /**
   * TEST_SCENARIO: Bob tries a conversation on Alice's page. The record
   * names Bob and the page he asked for, and nothing of Alice's page.
   */
  it("should record a caller who is not the owner without the page's agent", async () => {
    const { world, page } = conversationWorld();
    await world.openConversation(page, "main", { as: "bob" });

    expect(securityLog).toHaveBeenCalledWith(
      "warn",
      "artifact.conversation_open",
      {
        category: "authz",
        actor: "bob",
        actorKind: "user",
        surface: "ui",
        decision: "deny",
        target: page,
        reason: "invalid-request",
        detail: { conversation: "main" },
      },
    );
  });
});

describe("Page conversation — what the agent's side reads", () => {
  const listed = {
    connectionId: "provider-1",
    alias: "anthropic",
    status: "listed",
    models: [
      {
        name: "anthropic/claude-haiku-5",
        upstreamId: "claude-haiku-5",
        harnesses: ["claude-code"],
      },
    ],
  };

  function agentSide(
    listSessions: AgentSessionList = () => Promise.resolve([]),
  ) {
    const boundary = {
      inputs: () =>
        Promise.resolve({
          capabilities: null,
          catalog: { providers: [listed] },
        }),
      settle: () => ({
        pair: (pair: SessionPair | null | undefined) =>
          pair && { ...pair, settings: { "subagent-model": "small" } },
        settings: () => undefined,
      }),
    } as unknown as RunBoundary;
    return createPageConversationAgent({
      listSessions,
      spendHold: () => Promise.resolve(null),
      promptPair: () => Promise.resolve({ pair: null }),
      channelPair: () => Promise.resolve(undefined),
      boundary,
    });
  }

  /**
   * TEST_SCENARIO: a pair that names no model starts on the model the
   * runtime would pick from the owner's catalog, with the settings of the
   * run derived; a pair that names its model keeps it.
   */
  it("should settle a pair with the automatic model and the run's settings", async () => {
    const side = agentSide();

    await expect(
      side.settled("agent-a", {
        harness: "claude-code",
        provider: "provider-1",
        model: null,
      }),
    ).resolves.toEqual({
      harness: "claude-code",
      provider: "provider-1",
      model: "anthropic/claude-haiku-5",
      settings: { "subagent-model": "small" },
    });
    await expect(
      side.settled("agent-a", {
        harness: "claude-code",
        provider: "provider-1",
        model: "anthropic/claude-sonnet-5",
      }),
    ).resolves.toMatchObject({ model: "anthropic/claude-sonnet-5" });
  });

  /**
   * TEST_SCENARIO: the runtime lists a Session with the title the session
   * list shows, the harness's own title, which can sum up tool output, and
   * the start of the first typed prompt. A page gets only the start of the
   * prompt, and no title from a runtime too old to give it.
   */
  it("should take a session's title from its first prompt alone", async () => {
    const session = {
      sessionId: "s-1",
      mode: "chat",
      type: "page_conversation",
      threadTs: "page-conversation:a1:main:alice",
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:05.000Z",
      title: "Board · chat · main",
      customTitle: "Board · chat · main",
      autoTitle: "Read the deploy log",
      startedBy: { sub: "alice" },
    };
    runtimeSessionList.mockResolvedValueOnce({
      sessions: [
        { ...session, promptTitle: "Is the board green?" },
        { ...session, sessionId: "s-2" },
      ],
      nextCursor: null,
    });

    await expect(createAgentSessionList("agents")("agent-a")).resolves.toEqual([
      {
        sessionId: "s-1",
        type: "page_conversation",
        key: "page-conversation:a1:main:alice",
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:05.000Z",
        startedBy: "alice",
        title: "Is the board green?",
      },
      expect.objectContaining({ sessionId: "s-2", title: null }),
    ]);
    expect(runtimeSessionList).toHaveBeenCalledWith({
      channelTypes: ["artifact"],
    });
  });

  /**
   * TEST_SCENARIO: the runtime does not answer its session list. The
   * library is told nothing is known, so it refuses the page as unreachable.
   */
  it("should answer no sessions when the runtime does not answer", async () => {
    const side = agentSide(() => Promise.reject(new Error("closed")));

    await expect(side.sessions("agent-a")).resolves.toBeNull();
  });
});
