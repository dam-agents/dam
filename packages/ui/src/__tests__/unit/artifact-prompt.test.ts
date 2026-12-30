import {
  ARTIFACT_PROMPT_MAX_LENGTH,
  ARTIFACT_PROMPT_TYPE,
  type LibraryArtifact,
} from "api-server-api";
import { describe, expect, it } from "vitest";

import {
  artifactConversationRefusal,
  canSendArtifactChatPrompt,
  canStartArtifactSession,
  canUseArtifactAgentApi,
} from "../../modules/artifacts/lib/artifact-bridge.js";
import { readArtifactPrompt } from "../../modules/artifacts/lib/artifact-prompt.js";

const artifact: LibraryArtifact = {
  id: "page",
  slug: "dashboard",
  title: "Dashboard",
  kind: "html",
  fileName: "dashboard.html",
  contentType: "text/html",
  sizeBytes: 100,
  version: 2,
  folderId: null,
  agentId: "agent",
  sourcePath: null,
  icon: null,
  description: null,
  visibility: "private",
  interactive: true,
  expiresAt: null,
  viewCount: 0,
  shareUrl: null,
  viewers: [],
  createdAt: "2026-09-16",
  updatedAt: "2026-09-16",
};

describe("artifact callback eligibility", () => {
  it("allows the latest private interactive HTML in its agent's chat", () => {
    expect(canSendArtifactChatPrompt(artifact, "agent", 2)).toBe(true);
  });

  it("keeps the owner's callbacks after the page is shared with named people", () => {
    expect(
      canSendArtifactChatPrompt(
        { ...artifact, visibility: "restricted" },
        "agent",
        2,
      ),
    ).toBe(true);
  });

  it("keeps the owner's callbacks after the page is made public", () => {
    expect(
      canSendArtifactChatPrompt(
        { ...artifact, visibility: "public" },
        "agent",
        2,
      ),
    ).toBe(true);
  });

  it.each<Partial<LibraryArtifact>>([
    { interactive: false },
    { kind: "jsx" },
    { agentId: null },
    { agentId: "another-agent" },
  ])("refuses an ineligible artifact: %j", (patch) => {
    expect(
      canSendArtifactChatPrompt({ ...artifact, ...patch }, "agent", 2),
    ).toBe(false);
  });

  it("does not send from historical versions or missing contexts", () => {
    expect(canSendArtifactChatPrompt(artifact, "agent", 1)).toBe(false);
    expect(canSendArtifactChatPrompt(artifact, null, 2)).toBe(false);
    expect(canSendArtifactChatPrompt(null, "agent", 2)).toBe(false);
  });
});

describe("calling the publishing agent's API", () => {
  it("allows the latest interactive HTML of any visibility with no chat open", () => {
    expect(canUseArtifactAgentApi(artifact, 2)).toBe(true);
    expect(
      canUseArtifactAgentApi({ ...artifact, visibility: "restricted" }, 2),
    ).toBe(true);
    expect(
      canUseArtifactAgentApi({ ...artifact, visibility: "public" }, 2),
    ).toBe(true);
  });

  it("still keeps send-prompt-to-chat off with no chat open", () => {
    expect(canUseArtifactAgentApi(artifact, 2)).toBe(true);
    expect(canSendArtifactChatPrompt(artifact, null, 2)).toBe(false);
  });

  it.each<Partial<LibraryArtifact>>([
    { interactive: false },
    { kind: "jsx" },
    { agentId: null },
  ])("refuses an ineligible artifact: %j", (patch) => {
    expect(canUseArtifactAgentApi({ ...artifact, ...patch }, 2)).toBe(false);
  });

  it("refuses historical versions and a missing artifact", () => {
    expect(canUseArtifactAgentApi(artifact, 1)).toBe(false);
    expect(canUseArtifactAgentApi(null, 2)).toBe(false);
  });
});

describe("starting a session from an artifact outside a chat", () => {
  it("allows the latest interactive HTML its agent published", () => {
    expect(canStartArtifactSession(artifact, 2)).toBe(true);
    expect(
      canStartArtifactSession({ ...artifact, visibility: "restricted" }, 2),
    ).toBe(true);
    expect(
      canStartArtifactSession({ ...artifact, visibility: "public" }, 2),
    ).toBe(true);
  });

  it.each<Partial<LibraryArtifact>>([
    { interactive: false },
    { kind: "jsx" },
    { agentId: null },
  ])("refuses an ineligible artifact: %j", (patch) => {
    expect(canStartArtifactSession({ ...artifact, ...patch }, 2)).toBe(false);
  });

  it("refuses historical versions and a missing artifact", () => {
    expect(canStartArtifactSession(artifact, 1)).toBe(false);
    expect(canStartArtifactSession(null, 2)).toBe(false);
  });
});

describe("when the app refuses a page's conversation at once", () => {
  // TEST_SCENARIO: the app answers without the server where it knows the answer: a past version never chats, a page whose agent is gone shows its snapshot, and a page with no publishing agent cannot chat; the latest version of a live page asks the server.
  it.each<[string, Partial<LibraryArtifact>, number, boolean, string | null]>([
    ["the latest version", {}, 2, false, null],
    ["a past version", {}, 1, false, "past-version"],
    ["a past version whose agent is gone", {}, 1, true, "past-version"],
    ["the latest version whose agent is gone", {}, 2, true, "agent-gone"],
    [
      "a page no agent published",
      { agentId: null },
      2,
      false,
      "invalid-request",
    ],
  ])("decides %s", (_, patch, version, agentGone, reason) => {
    expect(
      artifactConversationRefusal(
        { ...artifact, ...patch },
        version,
        agentGone,
      ),
    ).toBe(reason);
  });
});

describe("artifact frame messages", () => {
  it("passes on a page's request for a session of its own", () => {
    const { port1, port2 } = new MessageChannel();
    const data = { type: ARTIFACT_PROMPT_TYPE, prompt: "Go", newSession: true };
    expect(readArtifactPrompt({ source: port1, data }, port1)).toEqual({
      prompt: "Go",
      newSession: true,
    });
    expect(
      readArtifactPrompt(
        { source: port1, data: { ...data, newSession: "yes" } },
        port1,
      ),
    ).toBeNull();
    port1.close();
    port2.close();
  });

  it("passes on the page's conversation key and drops a malformed one", () => {
    const { port1, port2 } = new MessageChannel();
    const data = {
      type: ARTIFACT_PROMPT_TYPE,
      prompt: "Go",
      conversation: "thread.R-1.v2_a-b",
    };
    expect(readArtifactPrompt({ source: port1, data }, port1)).toEqual({
      prompt: "Go",
      conversation: "thread.R-1.v2_a-b",
    });
    for (const conversation of ["", "a b", "x".repeat(65), "a/b", 3])
      expect(
        readArtifactPrompt(
          { source: port1, data: { ...data, conversation } },
          port1,
        ),
      ).toBeNull();
    port1.close();
    port2.close();
  });

  it("accepts only the exact frame and forwards only its prompt", () => {
    const { port1, port2 } = new MessageChannel();
    const data = {
      type: ARTIFACT_PROMPT_TYPE,
      prompt: "Refresh the dashboard",
      agentId: "other",
      sessionId: "other",
    };
    expect(readArtifactPrompt({ source: port1, data }, port1)).toEqual({
      prompt: data.prompt,
    });
    expect(readArtifactPrompt({ source: port2, data }, port1)).toBeNull();
    expect(readArtifactPrompt({ source: port1, data }, null)).toBeNull();
    port1.close();
    port2.close();
  });

  it.each([
    {},
    { type: "artifact.request", prompt: "Old API" },
    { type: ARTIFACT_PROMPT_TYPE, prompt: "  " },
    { type: ARTIFACT_PROMPT_TYPE, prompt: 123 },
    {
      type: ARTIFACT_PROMPT_TYPE,
      prompt: "x".repeat(ARTIFACT_PROMPT_MAX_LENGTH + 1),
    },
  ])("rejects malformed or oversized messages", (data) => {
    const { port1, port2 } = new MessageChannel();
    expect(readArtifactPrompt({ source: port1, data }, port1)).toBeNull();
    port1.close();
    port2.close();
  });
});
