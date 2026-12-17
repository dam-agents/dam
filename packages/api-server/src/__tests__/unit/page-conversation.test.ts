/**
 * TEST_OVERVIEW: A Page Conversation is the Session of one interactive page,
 * one name the page chooses and the page's owner. The platform picks it by a
 * key made of those three, so the key must never spell the key of another
 * page, name or person, nor the key of a Session a page's prompt opens, and
 * the parts read back from a key must be the ones it was made of. Its title
 * tells it apart from the page's prompt Sessions. The server opens a
 * conversation only for the owner of a live, interactive page that an Agent
 * published, on its latest version, and reads no feature flag for it.
 */
import { describe, expect, it } from "vitest";

import {
  conversationNameOf,
  pageConversationKey,
  pageConversationNameSchema,
  parsePageConversationKey,
} from "api-server-api";

import {
  pageConversationAccess,
  pageConversationTitle,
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
