// @vitest-environment happy-dom
// TEST_OVERVIEW: Whether a page may chat follows the document on screen. A document the server rendered without the seal is refused not-sealed before the server is asked, whatever the owner's flags say by then, and the conversations the app holds for a frame live only as long as the document they served: a new document in the same frame, sealed or not, starts from nothing.
import {
  ARTIFACT_CONVERSATION_TYPE,
  ARTIFACT_RESPONSE_TYPE,
} from "api-server-api";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { artifactConversationServer } from "../../modules/artifacts/api/conversations.js";
import {
  type ArtifactConversations,
  useArtifactConversations,
} from "../../modules/artifacts/hooks/use-artifact-conversations.js";
import {
  createPageFollowers,
  type PageFollow,
} from "../../modules/artifacts/lib/page-followers.js";
import type {
  FollowerSnapshot,
  SessionFollower,
} from "../../modules/sessions/lib/session-follower.js";

vi.mock("../../modules/artifacts/api/conversations.js", () => ({
  artifactConversationServer: vi.fn(),
  readFeatureFlags: () =>
    Promise.resolve({ "page-conversations": true, "sealed-artifacts": true }),
}));
vi.mock("../../modules/artifacts/lib/page-followers.js", () => ({
  createPageFollowers: vi.fn(),
}));

const SEALED_PAGE = "<!doctype html><meta> sealed shell of the board";
const UNSEALED_PAGE = "<p>the board, rendered without the seal</p>";

const open = {
  type: ARTIFACT_CONVERSATION_TYPE,
  id: "c1",
  op: "open",
  conversation: "main",
};

describe("a page's conversations follow the document on screen", () => {
  const postMessage = vi.fn();
  const pageWindow = { postMessage };
  const frame = {
    current: { contentWindow: pageWindow } as unknown as HTMLIFrameElement,
  };
  const server = { open: vi.fn(), list: vi.fn() };
  const made: { follow: ReturnType<typeof vi.fn>; closeAll: () => void }[] = [];
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  const conversations = (sealed: boolean): ArtifactConversations => ({
    artifactId: "art-1",
    agentId: "agent-1",
    version: 2,
    refusal: null,
    sealed,
    operable: true,
  });

  function Frame({ sealed, shown }: { sealed: boolean; shown: string }) {
    useArtifactConversations(frame, conversations(sealed), shown, undefined);
    return null;
  }

  const show = (sealed: boolean, shown: string) =>
    act(() => root.render(createElement(Frame, { sealed, shown })));

  const ask = async () => {
    window.dispatchEvent(
      Object.assign(new Event("message"), { data: open, source: pageWindow }),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    return postMessage.mock.lastCall?.[0] as unknown;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    made.length = 0;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.mocked(artifactConversationServer).mockReturnValue(server);
    vi.mocked(createPageFollowers).mockImplementation(() => {
      const follower: SessionFollower = {
        ready: Promise.resolve(),
        snapshot: (): FollowerSnapshot => ({
          messages: [],
          queue: [],
          turnRunning: false,
          turnFailed: false,
          sessionId: "s-1",
          waitingApproval: false,
          status: "live",
        }),
        send: vi.fn(),
        stop: vi.fn(),
        loadOlder: vi.fn(),
        close: vi.fn(),
      };
      const followers = {
        follow: vi.fn((): PageFollow => ({ ok: true, follower })),
        closeAll: vi.fn(),
      };
      made.push(followers);
      return followers;
    });
    server.open.mockResolvedValue({
      ok: true,
      agentId: "agent-1",
      sessionId: "s-1",
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  // TEST_SCENARIO: the owner turned sealing on, and the frame still shows the preview it rendered unsealed a moment before. The flags say yes, but what is on screen is unsealed, so the page is told not-sealed and the server is never asked.
  it("refuses a document rendered unsealed, whatever the flags say", async () => {
    show(false, UNSEALED_PAGE);
    expect(await ask()).toEqual({
      type: ARTIFACT_RESPONSE_TYPE,
      id: "c1",
      ok: false,
      reason: "not-sealed",
    });
    expect(server.open).not.toHaveBeenCalled();
    expect(made.every((f) => f.follow.mock.calls.length === 0)).toBe(true);
  });

  // TEST_SCENARIO: a conversation is open in a sealed frame, sealing goes off in another tab, and the frame's document is replaced in place by one rendered unsealed. Every follower of the old document closes, and the new document's open is refused not-sealed rather than answered from what the old one held.
  it("starts a new document in place from nothing", async () => {
    show(true, SEALED_PAGE);
    expect(await ask()).toMatchObject({ ok: true, state: "idle" });
    expect(server.open).toHaveBeenCalledTimes(1);
    const first = made[made.length - 1];
    show(false, UNSEALED_PAGE);
    expect(first?.closeAll).toHaveBeenCalled();
    expect(await ask()).toMatchObject({ ok: false, reason: "not-sealed" });
    expect(server.open).toHaveBeenCalledTimes(1);
  });

  // TEST_SCENARIO: a new version of the same sealed page loads into the frame; it must open its conversation again through the server, as any new document does.
  it("asks the server again for a new sealed document", async () => {
    show(true, SEALED_PAGE);
    await ask();
    show(true, `${SEALED_PAGE} v2`);
    expect(await ask()).toMatchObject({ ok: true });
    expect(server.open).toHaveBeenCalledTimes(2);
  });
});
