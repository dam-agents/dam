// TEST_OVERVIEW: The frame's side of a page's conversations. The app takes a conversation call only from the window of the frame it shows, answers it under the call's id, refuses at once what it knows cannot work, such as a past version or a malformed call, and closes every follower when the frame goes.
import {
  ARTIFACT_CONVERSATION_TYPE,
  ARTIFACT_RESPONSE_TYPE,
} from "api-server-api";
import type React from "react";
import { createElement, type EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { artifactConversationServer } from "../../modules/artifacts/api/conversations.js";
import {
  type ArtifactConversations,
  useArtifactConversations,
} from "../../modules/artifacts/hooks/use-artifact-conversations.js";
import { createPageFollowers } from "../../modules/artifacts/lib/page-followers.js";

const effects = vi.hoisted(() => new Set<EffectCallback>());

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof React>()),
  useEffect: (effect: EffectCallback) => effects.add(effect),
}));
vi.mock("../../modules/artifacts/api/conversations.js", () => ({
  artifactConversationServer: vi.fn(),
  readFeatureFlags: () =>
    Promise.resolve({ "page-conversations": true, "sealed-artifacts": true }),
}));
vi.mock("../../modules/artifacts/lib/page-followers.js", () => ({
  createPageFollowers: vi.fn(),
}));

const open = {
  type: ARTIFACT_CONVERSATION_TYPE,
  id: "c1",
  op: "open",
  conversation: "main",
};

describe("serving a page's conversations from its frame", () => {
  const postMessage = vi.fn();
  const frame = {
    current: { contentWindow: { postMessage } } as unknown as HTMLIFrameElement,
  };
  const server = { open: vi.fn(), list: vi.fn() };
  const followers = { follow: vi.fn(), closeAll: vi.fn() };
  const cleanups = new Set<() => void>();

  function mount(conversations: ArtifactConversations | undefined) {
    function Host() {
      useArtifactConversations(frame, conversations, "<p>page</p>", undefined);
      return null;
    }
    renderToStaticMarkup(createElement(Host));
    for (const effect of effects) {
      const cleanup = effect();
      if (cleanup) cleanups.add(cleanup);
    }
  }

  function unmount() {
    for (const cleanup of cleanups) cleanup();
    cleanups.clear();
  }

  function send(data: unknown, source: unknown = frame.current.contentWindow) {
    window.dispatchEvent(Object.assign(new Event("message"), { data, source }));
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  const latest: ArtifactConversations = {
    artifactId: "art-1",
    agentId: "agent-1",
    version: 3,
    refusal: null,
    sealed: true,
    operable: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(artifactConversationServer).mockReturnValue(server);
    vi.mocked(createPageFollowers).mockReturnValue(followers);
    server.open.mockResolvedValue({ ok: false, reason: "agent-gone" });
    vi.stubGlobal("window", new EventTarget());
  });

  afterEach(() => {
    unmount();
    effects.clear();
    vi.unstubAllGlobals();
  });

  // TEST_SCENARIO: the page asks to open "main"; the app asks the server for this artifact's and version's conversation and answers the frame under the call's id.
  it("asks the server for this page and answers the frame", async () => {
    mount(latest);
    send(open);
    await settle();
    expect(artifactConversationServer).toHaveBeenCalledExactlyOnceWith(
      "art-1",
      3,
    );
    expect(server.open).toHaveBeenCalledExactlyOnceWith("main");
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(
      {
        type: ARTIFACT_RESPONSE_TYPE,
        id: "c1",
        ok: false,
        reason: "agent-gone",
      },
      "*",
    );
  });

  // TEST_SCENARIO: another window, such as a frame inside the page or a popup, posts a conversation call; the app ignores it.
  it("ignores a call from another window", async () => {
    mount(latest);
    send(open, {});
    await settle();
    expect(server.open).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a past version never chats; the app answers past-version at once, so the page does not wait three minutes, and the server is not asked.
  it("answers a past version at once", async () => {
    mount({ ...latest, refusal: "past-version" });
    send(open);
    await settle();
    expect(server.open).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(
      {
        type: ARTIFACT_RESPONSE_TYPE,
        id: "c1",
        ok: false,
        reason: "past-version",
      },
      "*",
    );
  });

  // TEST_SCENARIO: a call with a bad name is answered invalid-request under its id, so the page's promise settles.
  it("answers a malformed call with invalid-request", async () => {
    mount(latest);
    send({ ...open, conversation: "../other" });
    await settle();
    expect(server.open).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(
      {
        type: ARTIFACT_RESPONSE_TYPE,
        id: "c1",
        ok: false,
        reason: "invalid-request",
      },
      "*",
    );
  });

  // TEST_SCENARIO: the frame goes, or shows another artifact or version; every follower of its page closes.
  it("closes the followers when the frame goes", () => {
    mount(latest);
    unmount();
    expect(followers.closeAll).toHaveBeenCalledOnce();
  });
});
