import { describe, it, expect } from "vitest";
import { createSessionMetadata, createWorld, frames } from "./acp-world.js";

/**
 * TEST_OVERVIEW: what a Session is stays as it started.
 *
 * A Session's type, its key (`threadTs`) and its title come with its
 * `session/new`. The api-server finds a messenger thread's Session and a
 * page's conversation by that type and key, so a client that resumes a
 * Session must not change them: else an Agent Editor could tag the owner's
 * private chat as the page's conversation, and the page would read it. A
 * title changes only through the runtime's own rename.
 */

const SESSION = "sess-identity";

function start(platform: Record<string, unknown>) {
  const metadata = createSessionMetadata().store;
  const world = createWorld({ sessionMetadata: metadata });
  const owner = world.connect();
  const open = frames.newSession(1);
  owner.send({ ...open, params: { ...open.params, _meta: { platform } } });
  world.harness().replyTo("session/new", { sessionId: SESSION });
  return { world, meta: () => metadata.get(SESSION)?.meta };
}

function resumeWith(
  world: ReturnType<typeof createWorld>,
  platform: Record<string, unknown>,
): void {
  world.connect().send({
    jsonrpc: "2.0",
    id: 9,
    method: "session/resume",
    params: { sessionId: SESSION, cwd: ".", _meta: { platform } },
  });
}

describe("acp-runtime: a Session's identity", () => {
  /**
   * TEST_SCENARIO: An editor resumes the owner's chat with the type and the
   * key of a page's conversation. The chat must stay a chat with no key, so
   * the page never finds it.
   */
  it("should keep a chat's type and key when a resume names others", () => {
    const { world, meta } = start({ type: "regular" });

    resumeWith(world, {
      type: "page_conversation",
      threadTs: "page-conversation:a1:main:ada-sub",
      customTitle: "Board · chat · main",
    });

    expect(meta()?.type).toBe("regular");
    expect(meta()?.threadTs).toBeUndefined();
    expect(meta()?.customTitle).toBeUndefined();
  });

  /**
   * TEST_SCENARIO: A Slack thread's Session is resumed with another thread's
   * key. It must keep its own key, type and title, so the thread's next
   * message still finds it and no other thread does.
   */
  it("should keep a thread Session's key, type and title", () => {
    const { world, meta } = start({
      type: "channel_slack",
      threadTs: "C1:170.1",
      customTitle: "triage",
    });

    resumeWith(world, {
      type: "page_conversation",
      threadTs: "C2:180.2",
      customTitle: "other",
    });

    expect(meta()).toMatchObject({
      type: "channel_slack",
      threadTs: "C1:170.1",
      customTitle: "triage",
    });
  });
});
