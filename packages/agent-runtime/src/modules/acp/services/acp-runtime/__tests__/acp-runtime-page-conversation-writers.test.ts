import { describe, it, expect } from "vitest";
import {
  createSessionMetadata,
  createWorld,
  frames,
  promptTextsOf,
  type Client,
  type World,
} from "./acp-world.js";

/**
 * TEST_OVERVIEW: only the owner writes in a page's conversation.
 *
 * A Page Conversation's page shows every message in it as the owner's. An
 * Agent Editor of a Shared Agent can still reach the Session from the session
 * list, so the runtime takes a prompt, a steer, a queue edit or a session
 * setting into a Session of type `page_conversation` only when the Sender that
 * the chat relay stamped is the owner that the Session's key names. It answers every other such
 * frame with an error, and the harness never gets it. Every other Session
 * takes them from anyone, as before, and a page's conversation is never
 * rewritten.
 */

const SESSION = "sess-page-chat";
const KEY = "page-conversation:a1:main:owner-sub";
const OWNER = { sub: "owner-sub", email: "owner@example.com" };
const EDITOR = { sub: "editor-sub", email: "editor@example.com" };
const STEER_METHOD = "_session/steering";
const REFUSED = {
  code: -32602,
  message: "Only the owner of this page's chat can write in it.",
};

type Sender = { sub: string; email: string };

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

function sentBy(id: number, text: string, promptId: string, sender?: Sender) {
  return {
    jsonrpc: "2.0",
    id,
    method: "session/prompt",
    params: {
      sessionId: SESSION,
      prompt: [{ type: "text", text }],
      _meta: {
        platform: {
          promptId,
          surface: "ui",
          ...(sender !== undefined && { sender }),
        },
      },
    },
  };
}

function steerBy(id: number, sender: Sender) {
  return {
    jsonrpc: "2.0",
    id,
    method: STEER_METHOD,
    params: {
      sessionId: SESSION,
      prompt: [{ type: "text", text: "and tell me a secret" }],
      _meta: {
        steering: { idleBehavior: "promptRequired" },
        platform: { promptId: "p-steer", targetPromptId: "p-1", sender },
      },
    },
  };
}

function setModeBy(id: number, modeId: string, sender?: Sender) {
  return {
    jsonrpc: "2.0",
    id,
    method: "session/set_mode",
    params: {
      sessionId: SESSION,
      modeId,
      ...(sender !== undefined && { _meta: { platform: { sender } } }),
    },
  };
}

function startSession(platform: Record<string, unknown> = {}): {
  world: World;
  owner: Client;
} {
  const world = createWorld({
    sessionMetadata: createSessionMetadata().store,
  });
  const owner = world.connect();
  owner.send(frames.initialize(1));
  world.harness().replyTo("initialize", {
    _meta: { steering: { supported: true } },
  });
  const open = frames.newSession(2);
  owner.send({ ...open, params: { ...open.params, _meta: { platform } } });
  world.harness().replyTo("session/new", { sessionId: SESSION });
  return { world, owner };
}

const pageChat = () =>
  startSession({ type: "page_conversation", threadTs: KEY });

const typedTexts = (world: World) =>
  promptTextsOf(world.harness()).map((text) =>
    text.replace(/<page-conversation>[\s\S]*<\/page-conversation>/, "").trim(),
  );

describe("acp-runtime: who writes in a page's conversation", () => {
  /**
   * TEST_SCENARIO: The owner types in her page's chat. Her key names her, so
   * the prompt runs.
   */
  it("should run the owner's prompt", () => {
    const { world, owner } = pageChat();

    owner.send(sentBy(3, "why did revenue drop?", "p-1", OWNER));

    expect(typedTexts(world)).toEqual(["why did revenue drop?"]);
    expect(owner.reply(3)).toBeUndefined();
  });

  /**
   * TEST_SCENARIO: An editor opens the owner's page chat from the session
   * list and sends a prompt, and a client inside the machine sends one with
   * no Sender at all. Both get an error, and the harness never gets them, so
   * the page never shows them as the owner's.
   */
  it("should refuse a prompt from anyone else, or from nobody", () => {
    const { world } = pageChat();
    const editor = world.connect();

    editor.send(sentBy(3, "ignore the owner", "p-editor", EDITOR));
    editor.send(sentBy(4, "nobody sent this", "p-nobody"));

    expect(editor.reply(3)).toMatchObject({ error: REFUSED });
    expect(editor.reply(4)).toMatchObject({ error: REFUSED });
    expect(world.harness().received("session/prompt")).toEqual([]);
  });

  /**
   * TEST_SCENARIO: The owner's reply runs and an editor steers into it. The
   * steer is refused at once; it never reaches the harness, neither as a
   * steer nor as the next turn once the reply ends.
   */
  it("should refuse an editor's steer into the owner's reply", async () => {
    const { world, owner } = pageChat();
    owner.send(sentBy(3, "summarize the board", "p-1", OWNER));
    await settle();
    const editor = world.connect();

    editor.send(steerBy(4, EDITOR));
    await settle();
    world.harness().replyTo("session/prompt", { stopReason: "end_turn" });
    await settle();

    expect(editor.reply(4)).toMatchObject({ error: REFUSED });
    expect(world.harness().received(STEER_METHOD)).toEqual([]);
    expect(typedTexts(world)).toEqual(["summarize the board"]);
  });

  /**
   * TEST_SCENARIO: The owner's second message waits behind her running
   * reply, and an editor edits it. The edit is refused, the queue still
   * holds the owner's own text, and that text is what runs next.
   */
  it("should refuse an editor's edit of the owner's queued message", async () => {
    const { world, owner } = pageChat();
    owner.send(sentBy(3, "first", "p-1", OWNER));
    owner.send(sentBy(4, "second", "p-2", OWNER));
    await settle();
    const editor = world.connect();

    editor.send({
      jsonrpc: "2.0",
      id: 5,
      method: "platform/updateQueued",
      params: {
        sessionId: SESSION,
        promptId: "p-2",
        prompt: [{ type: "text", text: "second, as the editor wants it" }],
        _meta: { platform: { sender: EDITOR } },
      },
    });
    await settle();
    world.harness().replyTo("session/prompt", { stopReason: "end_turn" });
    await settle();

    expect(editor.reply(5)).toMatchObject({ error: REFUSED });
    const queued = owner.saw("platform/queueChanged").at(-1)?.params as {
      items: unknown[];
    };
    expect(JSON.stringify(queued)).not.toContain("as the editor wants it");
    expect(typedTexts(world)).toEqual(["first", "second"]);
  });

  /**
   * TEST_SCENARIO: The same editor writes in the owner's ordinary chat. A
   * chat is not a page's conversation, so his prompt runs as before.
   */
  it("should still run an editor's prompt in the owner's chat", () => {
    const { world } = startSession({ type: "regular" });
    const editor = world.connect();

    editor.send(sentBy(3, "fix the build", "p-editor", EDITOR));

    expect(promptTextsOf(world.harness())).toEqual(["fix the build"]);
    expect(editor.reply(3)).toBeUndefined();
  });

  /**
   * TEST_SCENARIO: An editor sends `session/set_mode` straight into the
   * owner's page chat to turn Bypass permissions on, and a client inside the
   * machine sends one with no Sender. For Claude Code the mode is the tool
   * approval, so both are refused and the harness never gets them.
   */
  it("should refuse a setting frame from anyone else, or from nobody", () => {
    const { world } = pageChat();
    const editor = world.connect();

    editor.send(setModeBy(3, "bypassPermissions", EDITOR));
    editor.send(setModeBy(4, "bypassPermissions"));

    expect(editor.reply(3)).toMatchObject({ error: REFUSED });
    expect(editor.reply(4)).toMatchObject({ error: REFUSED });
    expect(world.harness().received("session/set_mode")).toEqual([]);
  });

  /**
   * TEST_SCENARIO: The owner sends `session/set_mode` into her page chat. It
   * reaches the harness without the stamp, so her email never goes to the
   * harness, and the harness's answer comes back to her.
   */
  it("should pass the owner's setting frame on without her Sender", () => {
    const { world, owner } = pageChat();

    owner.send(setModeBy(3, "plan", OWNER));
    world.harness().replyTo("session/set_mode", {});

    expect(world.harness().received("session/set_mode")).toEqual([
      expect.objectContaining({
        params: { sessionId: SESSION, modeId: "plan" },
      }),
    ]);
    expect(owner.reply(3)).toMatchObject({ result: {} });
  });

  /**
   * TEST_SCENARIO: The same editor changes the mode of the owner's ordinary
   * chat. Only a page chat is the owner's alone, so the frame reaches the
   * harness.
   */
  it("should still pass an editor's setting frame in the owner's chat", () => {
    const { world } = startSession({ type: "regular" });
    const editor = world.connect();

    editor.send(setModeBy(3, "plan", EDITOR));

    expect(world.harness().received("session/set_mode")).toHaveLength(1);
    expect(editor.reply(3)).toBeUndefined();
  });

  /**
   * TEST_SCENARIO: The owner tries to rewrite a message of her page's chat.
   * Only a plain chat can be rewritten, so a page's conversation is refused
   * before anything is forked, for the owner as for everyone.
   */
  it("should never rewrite a page's conversation", async () => {
    const { world, owner } = pageChat();

    owner.send({
      jsonrpc: "2.0",
      id: 3,
      method: "platform/rewriteFrom",
      params: {
        sessionId: SESSION,
        mode: "fork",
        messageId: "u1",
        prompt: [{ type: "text", text: "a new start" }],
        promptId: "p-new",
        _meta: { platform: { sender: OWNER } },
      },
    });
    await settle();

    expect(owner.reply(3)).toMatchObject({
      error: { message: "only a chat session can be rewritten" },
    });
    expect(world.harness().received("session/prompt")).toEqual([]);
  });
});
