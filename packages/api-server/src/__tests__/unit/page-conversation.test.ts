/**
 * TEST_OVERVIEW: A Page Conversation is the Session of one interactive page,
 * one name the page chooses and the page's owner. The platform picks it by a
 * key made of those three, so the key must never spell the key of another
 * page, name or person, nor the key of a Session a page's prompt opens, and
 * the parts read back from a key must be the ones it was made of. Its title
 * tells it apart from the page's prompt Sessions. The server opens a
 * conversation only for the owner of a live, interactive page that an Agent
 * published, on its latest version, and reads no feature flag for it. Among
 * the Agent's Sessions, a conversation is the oldest Session of the Page
 * Conversation type with exactly its key that the owner started with a
 * prompt, and a page's list holds one such Session per name, newest first,
 * with the title of its first message. A conversation with no Session yet
 * starts on a pair whose model is named.
 */
import { describe, expect, it } from "vitest";

import {
  conversationNameOf,
  pageConversationKey,
  pageConversationNameSchema,
  parsePageConversationKey,
} from "api-server-api";

import {
  findPageConversation,
  pageConversationAccess,
  pageConversationsOf,
  pageConversationStart,
  pageConversationTitle,
  type ListedSession,
} from "../../modules/artifact-library/domain/page-conversation.js";
import {
  ownerSessionTitle,
  viewerSessionKey,
} from "../../modules/artifact-library/domain/viewer-bridge.js";

const name = (raw: string) => pageConversationNameSchema.parse(raw);

describe("page conversation keys", () => {
  // TEST_SCENARIO: the key names the page, the conversation and the owner behind a prefix no other Session key uses, with the owner last, and reads back as those three.
  it("names the page, the conversation and the owner", () => {
    const key = pageConversationKey("a1", name("main"), "ada-sub");
    expect(key).toBe("page-conversation:a1:main:ada-sub");
    expect(parsePageConversationKey(key)).toEqual({
      artifactId: "a1",
      name: "main",
      ownerSub: "ada-sub",
    });
  });

  // TEST_SCENARIO: only a name the page's pattern allows becomes a key, so no name can carry a colon into it.
  it("takes only a name that holds no colon", () => {
    expect(pageConversationNameSchema.safeParse("main:x").success).toBe(false);
    expect(pageConversationNameSchema.safeParse("").success).toBe(false);
  });

  // TEST_SCENARIO: a sub may hold colons, so one person's key can end like another's; no two pages, names or owners may share a key, and such a key never reads back as the other owner's conversation.
  it("never spells the key of another page, name or person", () => {
    const keys = [
      pageConversationKey("a1", name("main"), "ada-sub"),
      pageConversationKey("a1", name("main"), "x:ada-sub"),
      pageConversationKey("a1", name("x"), "main:ada-sub"),
      pageConversationKey("a1", name("main"), "ben-sub"),
      pageConversationKey("a1", name("help"), "ada-sub"),
      pageConversationKey("a2", name("main"), "ada-sub"),
    ];
    expect(new Set(keys).size).toBe(keys.length);
    expect(conversationNameOf(keys[1]!, "a1", "ada-sub")).toBeNull();
    expect(conversationNameOf(keys[2]!, "a1", "ada-sub")).toBeNull();
    expect(parsePageConversationKey(keys[1]!)?.ownerSub).toBe("x:ada-sub");
  });

  // TEST_SCENARIO: a page's blind prompts keep their own Sessions, so no conversation key may be one of theirs, for the same page, name and person.
  it("never spells the key of a Session a page's prompt opens", () => {
    const key = pageConversationKey("a1", name("main"), "ada-sub");
    expect(key).not.toBe(viewerSessionKey("a1", "ada-sub"));
    expect(key).not.toBe(viewerSessionKey("a1", "ada-sub", "main"));
    expect(key.startsWith("artifact")).toBe(false);
  });
});

describe("reading a key back", () => {
  // TEST_SCENARIO: a page lists its conversations from the Agent's Session keys; it must find its own and nothing of another page or person.
  it("reads the name only from this page's and this owner's keys", () => {
    const key = pageConversationKey("a1", name("main"), "ada-sub");
    expect(conversationNameOf(key, "a1", "ada-sub")).toBe("main");
    expect(conversationNameOf(key, "a2", "ada-sub")).toBeNull();
    expect(conversationNameOf(key, "a1", "ben-sub")).toBeNull();
    expect(conversationNameOf(key, "a1", "sub")).toBeNull();
    expect(
      conversationNameOf(
        viewerSessionKey("a1", "ada-sub", "main"),
        "a1",
        "ada-sub",
      ),
    ).toBeNull();
  });

  // TEST_SCENARIO: any client may open a Session with any key, so a key the platform cannot have made reads as nothing rather than as a page.
  it("reads nothing from a key the platform cannot have made", () => {
    for (const key of [
      "page-conversation:a1::ada-sub",
      "page-conversation:a1:main:",
      "page-conversation::main:ada-sub",
      "page-conversation:a1:main",
      "page-conversation:a<1>:main:ada-sub",
      "artifact-conversation:a1:main:ada-sub",
    ])
      expect(parsePageConversationKey(key)).toBeNull();
  });
});

describe("page conversation titles", () => {
  // TEST_SCENARIO: the owner finds the conversation in the session list by the page's title and the conversation's name, and never confuses it with the Session a prompt with the same name opened.
  it("names the page, then its chat and the conversation", () => {
    expect(pageConversationTitle("Dash", name("main"))).toBe(
      "Dash · chat · main",
    );
    expect(pageConversationTitle("Dash", name("main"))).not.toBe(
      ownerSessionTitle("Dash", "main"),
    );
  });

  // TEST_SCENARIO: a long page title is shortened, and the part that tells the Sessions apart stays whole.
  it("stays within the title limit", () => {
    const long = pageConversationTitle("x".repeat(400), name("main"));
    expect(long).toHaveLength(200);
    expect(long.endsWith("… · chat · main")).toBe(true);
  });
});

describe("when a page's conversation may open", () => {
  const open: Parameters<typeof pageConversationAccess>[0] = {
    kind: "html",
    interactive: true,
    agentId: "helper",
    latestVersion: true,
    callerIsOwner: true,
    pageAgent: "live",
  };

  // TEST_SCENARIO: the owner opens a conversation on the latest version of a live page their Agent published, and reaches that Agent.
  it("opens for the owner of a live page", () => {
    expect(pageConversationAccess(open)).toEqual({
      allowed: true,
      agentId: "helper",
    });
  });

  // TEST_SCENARIO: each refusal names its reason, so the page can say why chat is off.
  it("names why it refuses", () => {
    const reason = (change: Partial<typeof open>) => {
      const access = pageConversationAccess({ ...open, ...change });
      return access.allowed ? null : access.reason;
    };
    expect(reason({ latestVersion: false })).toBe("past-version");
    expect(reason({ pageAgent: "disabled" })).toBe("agent-gone");
    expect(reason({ pageAgent: "deleted" })).toBe("agent-gone");
    expect(reason({ kind: "markdown" })).toBe("invalid-request");
    expect(reason({ interactive: false })).toBe("invalid-request");
    expect(reason({ agentId: null })).toBe("invalid-request");
  });

  // TEST_SCENARIO: a caller who is not the owner gets the refusal of a page that cannot chat, never one that says which version is shown or what state the owner's Agent is in.
  it("tells a caller who is not the owner nothing about the page", () => {
    expect(
      pageConversationAccess({
        ...open,
        callerIsOwner: false,
        latestVersion: false,
        pageAgent: "deleted",
      }),
    ).toEqual({ allowed: false, reason: "invalid-request" });
  });
});

describe("finding a page's conversation among the agent's sessions", () => {
  const key = pageConversationKey("a1", name("main"), "ada-sub");
  const session = (change: Partial<ListedSession>): ListedSession => ({
    sessionId: "s-1",
    type: "page_conversation",
    key,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:05.000Z",
    startedBy: "ada-sub",
    title: "Why is the build red?",
    ...change,
  });
  const find = (sessions: ListedSession[]) =>
    findPageConversation(sessions, key, "ada-sub");

  // TEST_SCENARIO: the conversation is the Session of the Page Conversation type whose key is exactly the conversation's key, started by the owner.
  it("finds the session of its key", () => {
    expect(find([session({})])?.sessionId).toBe("s-1");
  });

  // TEST_SCENARIO: a Session that never had a prompt has no transcript in some harnesses and cannot be loaded later, so it is never the conversation.
  it("skips a session that never had a prompt", () => {
    expect(find([session({ updatedAt: null })])).toBeNull();
    expect(find([session({ updatedAt: null, startedBy: null })])).toBeNull();
  });

  // TEST_SCENARIO: an editor of a Shared Agent, or an Agent with a key, started a Session of the right type through the chat relay that spells Ada's key. The key is only what a client asked for, so a Session that someone else started is never her page's conversation, even when it is the older one.
  it("never finds a session that someone else started with the key", () => {
    expect(find([session({ startedBy: "ben-sub" })])).toBeNull();
    expect(find([session({ startedBy: null })])).toBeNull();
    expect(
      find([
        session({ sessionId: "s-ben", startedBy: "ben-sub" }),
        session({ sessionId: "s-ada", createdAt: "2026-12-01T11:00:00.000Z" }),
      ])?.sessionId,
    ).toBe("s-ada");
  });

  // TEST_SCENARIO: two tabs sent a first message at the same moment and made two Sessions; every open answers the older one, also when it is listed second, and the Session id settles a tie.
  it("answers the oldest of two sessions of one conversation", () => {
    const newer = session({
      sessionId: "s-newer",
      createdAt: "2026-12-01T10:00:01.000Z",
    });
    const older = session({ sessionId: "s-older" });
    expect(find([newer, older])?.sessionId).toBe("s-older");
    expect(
      find([session({ sessionId: "s-b" }), session({ sessionId: "s-a" })])
        ?.sessionId,
    ).toBe("s-a");
  });

  // TEST_SCENARIO: a key of another page, name or person never finds this conversation's Session, nor does a page's blind prompt Session, of type `artifact`, with the same name or even the same key.
  it("never finds a session of another page, name, person or kind", () => {
    const others = [
      session({ key: pageConversationKey("a2", name("main"), "ada-sub") }),
      session({ key: pageConversationKey("a1", name("help"), "ada-sub") }),
      session({ key: pageConversationKey("a1", name("main"), "ben-sub") }),
      session({
        type: "artifact",
        key: viewerSessionKey("a1", "ada-sub", "main"),
      }),
      session({ type: "artifact" }),
      session({ type: null }),
    ];
    expect(find(others)).toBeNull();
  });
});

describe("listing a page's conversations", () => {
  const entry = (
    sessionId: string,
    conversation: string,
    updatedAt: string | null,
    change: Partial<ListedSession> = {},
  ): ListedSession => ({
    sessionId,
    type: "page_conversation",
    key: pageConversationKey("a1", name(conversation), "ada-sub"),
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt,
    startedBy: updatedAt === null ? null : "ada-sub",
    title: updatedAt === null ? null : `About ${conversation}`,
    ...change,
  });

  // TEST_SCENARIO: the page lists only its own conversations of its owner that hold a message, newest first, with the Session an open of each name finds; a Session someone else started with one of its keys is not one of them.
  it("lists this page's conversations of this owner, newest first", () => {
    const listed = pageConversationsOf(
      [
        entry("s-old", "old", "2026-12-01T10:00:00.000Z"),
        entry("s-main", "main", "2026-12-03T10:00:00.000Z"),
        entry("s-main-later", "main", "2026-12-04T10:00:00.000Z", {
          createdAt: "2026-12-02T10:00:00.000Z",
        }),
        entry("s-help", "help", "2026-12-02T10:00:00.000Z"),
        entry("s-empty", "empty", null),
        entry("s-planted", "planted", "2026-12-05T10:00:00.000Z", {
          startedBy: "ben-sub",
        }),
        entry("s-other-page", "main", "2026-12-05T10:00:00.000Z", {
          key: pageConversationKey("a2", name("main"), "ada-sub"),
        }),
        entry("s-other-owner", "mine", "2026-12-05T10:00:00.000Z", {
          key: pageConversationKey("a1", name("mine"), "ben-sub"),
          startedBy: "ben-sub",
        }),
        entry("s-blind", "main", "2026-12-05T10:00:00.000Z", {
          type: "artifact",
          key: viewerSessionKey("a1", "ada-sub", "main"),
        }),
      ],
      "a1",
      "ada-sub",
    );
    expect(listed).toEqual([
      {
        name: "main",
        sessionId: "s-main",
        updatedAt: "2026-12-03T10:00:00.000Z",
        title: "About main",
      },
      {
        name: "help",
        sessionId: "s-help",
        updatedAt: "2026-12-02T10:00:00.000Z",
        title: "About help",
      },
      {
        name: "old",
        sessionId: "s-old",
        updatedAt: "2026-12-01T10:00:00.000Z",
        title: "About old",
      },
    ]);
  });

  // TEST_SCENARIO: a page shows its chats by their titles, so each entry has the title of the first message of the Session an open of its name finds, not of a later Session with the same name. An agent whose runtime is too old to give the title lists the chat with no title.
  it("names each conversation by its first message", () => {
    const listed = pageConversationsOf(
      [
        entry("s-first", "a1b2", "2026-12-01T10:00:00.000Z", {
          title: "Why is the build red?",
        }),
        entry("s-second", "a1b2", "2026-12-02T10:00:00.000Z", {
          createdAt: "2026-12-01T11:00:00.000Z",
          title: "A message of the same moment",
        }),
        entry("s-old-runtime", "c3d4", "2026-12-01T09:00:00.000Z", {
          title: null,
        }),
      ],
      "a1",
      "ada-sub",
    );
    expect(listed.map(({ name, title }) => ({ name, title }))).toEqual([
      { name: "a1b2", title: "Why is the build red?" },
      { name: "c3d4", title: null },
    ]);
  });
});

describe("starting a page's conversation", () => {
  const key = pageConversationKey("a1", name("main"), "ada-sub");
  const start = (
    pair: Parameters<typeof pageConversationStart>[0]["pair"],
    followsChannel: boolean,
  ) =>
    pageConversationStart({
      key,
      title: "Board · chat · main",
      pair,
      followsChannel,
    });

  // TEST_SCENARIO: the start names the key, the title and the whole pair with its model, and marks a channel pair as followed, so the browser's session/new needs nothing filled in.
  it("names the pair and its model, and whether it follows the channel", () => {
    const pair = {
      harness: "claude-code",
      provider: "p-1",
      model: "anthropic/claude-haiku-5",
      settings: { "subagent-model": "small" },
    };
    expect(start(pair, true)).toEqual({
      platform: {
        type: "page_conversation",
        threadTs: key,
        customTitle: "Board · chat · main",
        follows: "channel",
        ...pair,
      },
    });
    expect(start(pair, false)?.platform).not.toHaveProperty("follows");
  });

  // TEST_SCENARIO: a pair with no model, or no pair at all because no provider can run the harness, cannot start a conversation: the chat relay would fill in the chat default.
  it("starts nothing when no model can be named", () => {
    expect(
      start({ harness: "claude-code", provider: "p-1", model: null }, true),
    ).toBeNull();
    expect(start(null, true)).toBeNull();
  });

  // TEST_SCENARIO: a runtime that routes no Session Pairs gets no pair, and the relay fills none in for it either.
  it("names no pair for a runtime that routes none", () => {
    expect(start(undefined, true)).toEqual({
      platform: {
        type: "page_conversation",
        threadTs: key,
        customTitle: "Board · chat · main",
      },
    });
  });
});
