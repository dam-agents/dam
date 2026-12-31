import { afterEach, describe, it, expect, vi } from "vitest";
import {
  createInMemoryUndeliveredStore,
  createSessionMetadata,
  createWorld,
  frames,
  promptTextsOf,
} from "./acp-world.js";

const redaction = vi.hoisted(() => ({ failing: false }));

vi.mock("api-server-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("api-server-api")>();
  return {
    ...actual,
    redactSensitive: (text: string) => {
      if (redaction.failing) throw new Error(`cannot scan: ${text}`);
      return actual.redactSensitive(text);
    },
  };
});

/**
 * TEST_OVERVIEW: prompt delivery feedback.
 *
 * A session runs one prompt at a time. If a client sends session/prompt
 * while another prompt is still running, the runtime puts the new prompt
 * in a queue and forwards it to the harness when the running one finishes.
 * The queue holds at most 32 prompts; the next one is rejected with an
 * error response whose data.code is PROMPT_QUEUE_FULL.
 *
 * A client can put a promptId into the prompt's _meta.platform field. The
 * runtime then tells that client what happened to the prompt, as
 * notifications sent only to that client: platform/promptAccepted (with
 * queued: true or false) when the runtime takes it, platform/promptStarted
 * when it is forwarded to the harness. A prompt without a promptId gets no
 * notifications and works exactly as before.
 *
 * The queue lives and dies with the harness process. When the harness
 * exits, every active turn and queued prompt is dropped, nothing is ever
 * forwarded to the dead process, and the runtime reports idle.
 *
 * The text a client sends is redacted before anything uses it. A social
 * security number, phone number, card, key or password in a prompt, a queue
 * edit, a rewrite, an undelivered prompt, a new Session's title or an answer
 * to an agent request is replaced by a placeholder such as `[a phone number]`
 * before the runtime queues, logs, titles or forwards it. An email address
 * stays. A frame of any other method passes as it is. When the scan fails,
 * the frame is dropped, a request is answered with a generic error, and
 * nothing of the text reaches the log or the reply.
 */

const flushMicrotasks = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

const SESSION = "sess-delivery";

function promptWithId(
  id: number,
  sessionId: string,
  text: string,
  promptId: string,
  retryOf?: string,
): object {
  return {
    jsonrpc: "2.0",
    id,
    method: "session/prompt",
    params: {
      sessionId,
      prompt: [{ type: "text", text }],
      _meta: { platform: { promptId, retryOf } },
    },
  };
}

describe("acp-runtime: prompt delivery", () => {
  /**
   * TEST_SCENARIO: A prompt with a promptId arrives on a session with nothing
   * running. The client must get promptAccepted (queued: false) and then
   * promptStarted. The harness must receive the prompt without the
   * _meta.platform block — the promptId is between client and runtime, the
   * harness should never see it.
   */
  it("should tell the sender its prompt was accepted and started when the session is free", () => {
    const world = createWorld();

    const alice = world.connect();
    alice.send(frames.newSession(1));
    world.harness().replyTo("session/new", { sessionId: SESSION });
    alice.send(promptWithId(2, SESSION, "lint the repo", "p-1"));

    expect(alice.saw("platform/promptAccepted").map((f) => f.params)).toEqual([
      { sessionId: SESSION, promptId: "p-1", queued: false },
    ]);
    expect(alice.saw("platform/promptStarted").map((f) => f.params)).toEqual([
      { sessionId: SESSION, promptId: "p-1" },
    ]);

    const [prompt] = world.harness().received("session/prompt");
    expect(prompt.params).not.toHaveProperty("_meta");
  });

  /**
   * TEST_SCENARIO: A second prompt arrives while the first is still running.
   * The client must get promptAccepted (queued: true) right away — without
   * it, a queued prompt looks lost, because it produces nothing for as long
   * as the first one runs. promptStarted must come only after the harness
   * answers the first prompt and the runtime forwards the second.
   */
  it("should report queued at once and started only when the turn ahead ends", () => {
    const world = createWorld();

    const alice = world.connect();
    alice.send(frames.newSession(1));
    world.harness().replyTo("session/new", { sessionId: SESSION });
    alice.send(promptWithId(2, SESSION, "first task", "p-1"));
    alice.send(promptWithId(3, SESSION, "second task", "p-2"));

    expect(alice.saw("platform/promptAccepted").map((f) => f.params)).toEqual([
      { sessionId: SESSION, promptId: "p-1", queued: false },
      { sessionId: SESSION, promptId: "p-2", queued: true },
    ]);
    expect(alice.saw("platform/promptStarted").map((f) => f.params)).toEqual([
      { sessionId: SESSION, promptId: "p-1" },
    ]);

    world.harness().replyTo("session/prompt", { stopReason: "end_turn" });

    expect(alice.saw("platform/promptStarted").map((f) => f.params)).toEqual([
      { sessionId: SESSION, promptId: "p-1" },
      { sessionId: SESSION, promptId: "p-2" },
    ]);
    expect(promptTextsOf(world.harness())).toEqual([
      "first task",
      "second task",
    ]);
  });

  /**
   * TEST_SCENARIO: The notifications describe one client's send, not the
   * conversation. So they go only to the client that sent the prompt, and
   * they are not written to the transcript. Another client attached at the
   * time must not get them, and a client that loads the session later must
   * not get them replayed.
   */
  it("should tell only the sender, and never replay the notifications", () => {
    const world = createWorld();

    const alice = world.connect();
    alice.send(frames.newSession(1));
    world.harness().replyTo("session/new", { sessionId: SESSION });
    const bob = world.connect();
    bob.send(frames.loadSession(1, SESSION));

    alice.send(promptWithId(2, SESSION, "audit the deps", "p-1"));
    world.harness().replyTo("session/prompt", { stopReason: "end_turn" });

    expect(bob.saw("platform/promptAccepted")).toEqual([]);
    expect(bob.saw("platform/promptStarted")).toEqual([]);

    const carol = world.connect();
    carol.send(frames.loadSession(1, SESSION));
    expect(carol.saw("platform/promptAccepted")).toEqual([]);
    expect(carol.saw("platform/promptStarted")).toEqual([]);
  });

  /**
   * TEST_SCENARIO: A prompt without a promptId — sent by the CLI, a channel
   * worker, or an older client. It must behave exactly as before the
   * notifications existed: the prompt runs and gets its response, and no
   * platform/* notification is sent to a client that never asked for one.
   */
  it("should stay silent for a sender that mints no promptId", () => {
    const world = createWorld();

    const alice = world.connect();
    alice.send(frames.newSession(1));
    world.harness().replyTo("session/new", { sessionId: SESSION });
    alice.send(frames.prompt(2, SESSION, "plain prompt"));
    world.harness().replyTo("session/prompt", { stopReason: "end_turn" });

    expect(alice.saw("platform/promptAccepted")).toEqual([]);
    expect(alice.saw("platform/promptStarted")).toEqual([]);
    expect(alice.reply(2)?.result).toEqual({ stopReason: "end_turn" });
  });

  /**
   * TEST_SCENARIO: A client sends session/prompt with an empty-string session
   * id. The Prompt Scheduler must still take the turn, so the runtime counts
   * it as busy and cannot recycle the harness while it runs. Only Pending
   * Agent Requests treat an empty session id as no session; the prompt path
   * keeps the raw id it always had.
   */
  it("should schedule a prompt with an empty-string session id", () => {
    const world = createWorld();

    const alice = world.connect();
    alice.send(frames.prompt(1, "", "prompt with no session"));

    expect(world.harness().received("session/prompt")).toHaveLength(1);
    expect(world.runtime.status().idle).toBe(false);
  });

  /**
   * TEST_SCENARIO: One prompt is running and 32 are queued — the queue is
   * full. The next prompt must be rejected with an error response whose
   * data.code is PROMPT_QUEUE_FULL, so the client can tell a full queue
   * from other errors. The rejection must not damage anything: the 33
   * accepted prompts still run, in order, and the rejected one never
   * reaches the harness.
   */
  it("should refuse the prompt past the cap and still run everything queued", () => {
    const world = createWorld();

    const alice = world.connect();
    alice.send(frames.newSession(1));
    world.harness().replyTo("session/new", { sessionId: SESSION });

    alice.send(frames.prompt(100, SESSION, "task 0"));
    for (let i = 1; i <= 32; i++) {
      alice.send(frames.prompt(100 + i, SESSION, `task ${i}`));
    }
    alice.send(frames.prompt(200, SESSION, "one too many"));

    const refusal = alice.reply(200);
    expect(refusal?.error).toMatchObject({
      code: -32000,
      data: { code: "PROMPT_QUEUE_FULL" },
    });
    expect((refusal?.error as { message: string }).message).toContain(SESSION);

    for (let i = 0; i <= 32; i++) {
      world.harness().replyTo("session/prompt", { stopReason: "end_turn" });
    }
    const texts = promptTextsOf(world.harness());
    expect(texts).toHaveLength(33);
    expect(texts[0]).toBe("task 0");
    expect(texts[32]).toBe("task 32");
    expect(texts).not.toContain("one too many");
    expect(alice.reply(132)?.result).toEqual({ stopReason: "end_turn" });
  });

  /**
   * TEST_SCENARIO: The harness dies while one prompt runs and another waits
   * in the queue. The turn and the queue must die with the process: the
   * runtime must report idle right away, or a dead harness blocks idle
   * reporting and env recycling forever. And a response line that arrives
   * after the exit must not promote the queued prompt — there is no process
   * to run it, so forwarding it would record a turn that never started.
   */
  it("should drop turn state when the harness dies and never promote onto the dead process", async () => {
    const world = createWorld();

    const alice = world.connect();
    alice.send(frames.newSession(1));
    world.harness().replyTo("session/new", { sessionId: SESSION });
    alice.send(promptWithId(2, SESSION, "first task", "p-1"));
    alice.send(promptWithId(3, SESSION, "second task", "p-2"));

    world.harness().exit();
    await flushMicrotasks();

    expect(world.runtime.status().idle).toBe(true);

    world.harness().replyTo("session/prompt", { stopReason: "end_turn" });

    expect(promptTextsOf(world.harness())).toEqual(["first task"]);
    expect(world.runtime.status().idle).toBe(true);
  });

  /**
   * TEST_SCENARIO: Two prompts were recorded as undelivered. A new turn runs
   * with another prompt behind it, and the user sends the second undelivered
   * one again, then the first. Both run ahead of the prompt sent after them,
   * in the order they were first sent.
   */
  it("should run a retried prompt ahead of the prompts sent after it", () => {
    const undeliveredPrompts = createInMemoryUndeliveredStore();
    undeliveredPrompts.remember(
      SESSION,
      ["first", "second"].map((text, i) => ({
        id: `lost-${text}`,
        blocks: [{ type: "text" as const, text }],
        droppedAttachments: [],
        recordedAt: `2026-01-01T00:00:0${i}.000Z`,
      })),
    );
    const world = createWorld({ undeliveredPrompts });
    const alice = world.connect();
    alice.send(frames.newSession(1));
    world.harness().replyTo("session/new", { sessionId: SESSION });
    alice.send(promptWithId(2, SESSION, "long turn", "p-2"));
    alice.send(promptWithId(3, SESSION, "third", "p-3"));
    alice.send(promptWithId(4, SESSION, "second", "p-4", "lost-second"));
    alice.send(promptWithId(5, SESSION, "first", "p-5", "lost-first"));
    for (let i = 0; i < 4; i++)
      world.harness().replyTo("session/prompt", { stopReason: "end_turn" });

    expect(promptTextsOf(world.harness())).toEqual([
      "long turn",
      "first",
      "second",
      "third",
    ]);
  });
});

const SSN = "123-45-6789";
const PHONE = "415-555-0132";
const EMAIL = "pat@example.com";
const SENSITIVE = `ssn ${SSN}, call ${PHONE}, mail ${EMAIL}`;
const REDACTED = `ssn [a social security number], call [a phone number], mail ${EMAIL}`;

const leaks = (value: unknown): boolean => {
  const text = JSON.stringify(value);
  return text.includes(SSN) || text.includes(PHONE);
};

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

function editablePrompt(
  id: number,
  text: string,
  promptId: string,
  blocks: object[] = [],
): object {
  return {
    jsonrpc: "2.0",
    id,
    method: "session/prompt",
    params: {
      sessionId: SESSION,
      prompt: [{ type: "text", text }, ...blocks],
      _meta: { platform: { promptId, surface: "ui" } },
    },
  };
}

function openSession(options: Parameters<typeof createWorld>[0] = {}) {
  const world = createWorld(options);
  const alice = world.connect();
  alice.send(frames.newSession(1));
  world.harness().replyTo("session/new", { sessionId: SESSION });
  return { world, alice };
}

describe("acp-runtime: prompt delivery of text with personal data", () => {
  afterEach(() => {
    redaction.failing = false;
  });

  /**
   * TEST_SCENARIO: A prompt carries a social security number, a phone number
   * and an email address. The harness, the Session's title, the queue record
   * and the transcript must hold the placeholders and not the numbers, and the
   * email address stays.
   */
  it("should redact a prompt before it is queued, titled, echoed or forwarded", () => {
    const metadata = createSessionMetadata().store;
    const { world } = openSession({ sessionMetadata: metadata });
    const alice = world.connect();
    alice.send(editablePrompt(2, SENSITIVE, "p-1"));
    alice.send(editablePrompt(3, SENSITIVE, "p-2"));

    expect(promptTextsOf(world.harness())).toEqual([REDACTED]);
    expect(metadata.get(SESSION)?.meta.title).toBe(REDACTED);
    world.harness().replyTo("session/prompt", { stopReason: "end_turn" });
    expect(promptTextsOf(world.harness())).toEqual([REDACTED, REDACTED]);
    const logged = world.runtime.sessionFrames(SESSION).frames;
    expect(leaks(logged)).toBe(false);
    expect(logged.join("\n")).toContain("[a social security number]");
    expect(leaks(alice.saw("platform/queueChanged"))).toBe(false);
  });

  /**
   * TEST_SCENARIO: A prompt has text, an image, a link and an embedded
   * resource, and each holds a number that looks personal. Only the text of the
   * text block and of the resource is redacted; the image data, the link's
   * address and name, and the resource's address stay as they were sent.
   */
  it("should redact only the text fields of a prompt's blocks", () => {
    const { world, alice } = openSession();
    const image = { type: "image", data: SSN, mimeType: "image/png" };
    const link = {
      type: "resource_link",
      uri: `file:///${PHONE}`,
      name: PHONE,
    };
    const resource = {
      type: "resource",
      resource: { uri: "file:///notes.txt", text: SENSITIVE },
    };

    alice.send(editablePrompt(2, SENSITIVE, "p-1", [image, link, resource]));

    const [forwarded] = world.harness().received("session/prompt");
    expect((forwarded?.params as { prompt: unknown[] }).prompt).toEqual([
      { type: "text", text: REDACTED },
      image,
      link,
      {
        type: "resource",
        resource: { uri: "file:///notes.txt", text: REDACTED },
      },
    ]);
  });

  /**
   * TEST_SCENARIO: A request of a method the runtime does not read for text
   * goes to the harness as the client sent it, even when a field holds a
   * number that looks personal.
   */
  it("should pass a frame of another method on unchanged", () => {
    const { world, alice } = openSession();

    alice.send({
      jsonrpc: "2.0",
      id: 2,
      method: "custom/note",
      params: { sessionId: SESSION, note: SENSITIVE },
    });

    expect(world.harness().received("custom/note")[0]?.params).toEqual({
      sessionId: SESSION,
      note: SENSITIVE,
    });
  });

  /**
   * TEST_SCENARIO: A queued prompt is edited, and the new text carries the
   * numbers. The queue and the harness must get the placeholders when the
   * prompt's turn comes.
   */
  it("should redact the text of a queue edit", () => {
    const { world, alice } = openSession();
    alice.send(editablePrompt(2, "long turn", "p-1"));
    alice.send(editablePrompt(3, "to be edited", "p-2"));

    alice.send({
      jsonrpc: "2.0",
      id: 4,
      method: "platform/updateQueued",
      params: {
        sessionId: SESSION,
        promptId: "p-2",
        prompt: [{ type: "text", text: SENSITIVE }],
      },
    });
    world.harness().replyTo("session/prompt", { stopReason: "end_turn" });

    expect(alice.reply(4)).toMatchObject({ result: {} });
    expect(promptTextsOf(world.harness())).toEqual(["long turn", REDACTED]);
    expect(leaks(alice.saw("platform/queueChanged"))).toBe(false);
    expect(leaks(world.runtime.sessionFrames(SESSION).frames)).toBe(false);
  });

  /**
   * TEST_SCENARIO: A rewrite from the first message sends a new prompt and a
   * title that carry the numbers. The new Session's prompt and its custom
   * title hold the placeholders.
   */
  it("should redact the prompt and the title of a rewrite", async () => {
    const metadata = createSessionMetadata();
    metadata.store.set(SESSION, { ref: "ref-original" });
    const world = createWorld({ sessionMetadata: metadata.store });
    const bob = world.connect();
    bob.send(frames.initialize(1));
    world.harness().replyTo("initialize", {
      agentCapabilities: { sessionCapabilities: { fork: {} } },
    });
    await settle();

    bob.send({
      jsonrpc: "2.0",
      id: 2,
      method: "platform/rewriteFrom",
      params: {
        sessionId: SESSION,
        mode: "fork",
        messageId: "u1",
        upToMessageId: null,
        prompt: [{ type: "text", text: SENSITIVE }],
        promptId: "p-new",
        title: SENSITIVE,
      },
    });
    await settle();
    world.harness().replyTo("session/new", { sessionId: "s-copy" });
    await settle();

    expect(promptTextsOf(world.harness())).toEqual([REDACTED]);
    expect(metadata.store.get("s-copy")?.meta.customTitle).toBe(REDACTED);
  });

  /**
   * TEST_SCENARIO: A client records a prompt it could not deliver, with the
   * numbers in its text and in the reason. The store keeps the placeholders.
   */
  it("should redact an undelivered prompt's text and reason", () => {
    const undeliveredPrompts = createInMemoryUndeliveredStore();
    const { alice } = openSession({ undeliveredPrompts });

    alice.send({
      jsonrpc: "2.0",
      id: 2,
      method: "platform/recordUndelivered",
      params: {
        sessionId: SESSION,
        prompts: [
          {
            id: "lost-1",
            recordedAt: "2026-01-01T00:00:00.000Z",
            blocks: [{ type: "text", text: SENSITIVE }],
            reason: `offline, last call ${PHONE}`,
          },
        ],
      },
    });

    expect(undeliveredPrompts.readFor(SESSION)).toMatchObject([
      {
        id: "lost-1",
        blocks: [{ type: "text", text: REDACTED }],
        reason: "offline, last call [a phone number]",
      },
    ]);
  });

  /**
   * TEST_SCENARIO: A channel names a new Session's title from a message that
   * carries the numbers. The Session keeps the title with placeholders.
   */
  it("should redact the title a new Session names", () => {
    const metadata = createSessionMetadata().store;
    const world = createWorld({ sessionMetadata: metadata });
    const client = world.connect({ viewer: false });
    const open = frames.newSession(1);

    client.send({
      ...open,
      params: { ...open.params, _meta: { platform: { title: SENSITIVE } } },
    });
    world.harness().replyTo("session/new", { sessionId: SESSION });

    expect(metadata.get(SESSION)?.meta.title).toBe(REDACTED);
  });

  /**
   * TEST_SCENARIO: The harness has not loaded the Session, so the prompt
   * waits for the load and the runtime handles it a second time when the
   * load ends. The harness gets the placeholders, once.
   */
  it("should redact a prompt held until its Session loads", () => {
    const world = createWorld();
    const alice = world.connect();
    alice.send(frames.initialize(1));
    world.harness().replyTo("initialize", {
      agentCapabilities: { loadSession: true },
    });

    alice.send(editablePrompt(2, SENSITIVE, "p-1"));
    expect(promptTextsOf(world.harness())).toEqual([]);
    world.harness().replyToSession("session/load", SESSION, {});

    expect(promptTextsOf(world.harness())).toEqual([REDACTED]);
    expect(leaks(world.runtime.sessionFrames(SESSION).frames)).toBe(false);
  });

  /**
   * TEST_SCENARIO: A client sends before the runtime can start the harness,
   * so the runtime keeps its frames and replays them in order when the
   * environment arrives. The replayed frame is redacted like a live one.
   */
  it("should redact a frame the runtime kept until the harness could start", () => {
    const metadata = createSessionMetadata().store;
    const world = createWorld({
      envReadyAtBoot: false,
      sessionMetadata: metadata,
    });
    const client = world.connect({ viewer: false });
    const open = frames.newSession(2);

    client.send(frames.initialize(1));
    client.send({
      ...open,
      params: { ...open.params, _meta: { platform: { title: SENSITIVE } } },
    });
    expect(world.harnessStarted()).toBe(false);
    world.runtime.refreshEnv({ force: false });
    world.harness().replyTo("initialize");
    world.harness().replyTo("session/new", { sessionId: SESSION });

    expect(metadata.get(SESSION)?.meta.title).toBe(REDACTED);
  });

  /**
   * TEST_SCENARIO: A person answers a tool call approval and the answer
   * carries typed text. The harness gets the text redacted, and the option the
   * person picked and the Sender who answered stay as sent, since the runtime
   * reads both: the option id picks the verdict, and the Sender is recorded.
   */
  it("should redact the text of an answer but keep the option and the Sender", () => {
    const metadata = createSessionMetadata();
    const { world } = openSession({ sessionMetadata: metadata.store });
    const owner = world.connect();
    owner.send(frames.loadSession(2, SESSION));
    const answeredBy = { sub: PHONE, email: "owner@example.com" };
    const asked = frames.requestPermission(7, SESSION);
    world.harness().emit({
      ...asked,
      params: {
        ...asked.params,
        options: [{ optionId: SSN, name: "Allow", kind: "allow_once" }],
      },
    });

    owner.send({
      jsonrpc: "2.0",
      id: 7,
      result: {
        outcome: { outcome: "selected", optionId: SSN },
        note: SENSITIVE,
        _meta: { platform: { answeredBy } },
      },
    });

    expect(world.harness().answersTo(7)).toEqual([
      {
        jsonrpc: "2.0",
        id: 7,
        result: {
          outcome: { outcome: "selected", optionId: SSN },
          note: REDACTED,
        },
      },
    ]);
    expect(owner.saw("platform/verdictRecorded")[0]?.params).toMatchObject({
      verdict: { toolCallId: "tc-7", kind: "allow_once", by: answeredBy },
    });
  });

  /**
   * TEST_SCENARIO: The scan fails on a prompt. The prompt must not be queued,
   * logged or forwarded, the sender gets one generic error that names no part
   * of the text, and the log names the method only. The next frame of another
   * method still passes.
   */
  it("should drop a prompt the scan fails on and answer with a generic error", () => {
    const logs: string[] = [];
    const { world, alice } = openSession({ log: (msg) => logs.push(msg) });
    redaction.failing = true;

    alice.send(editablePrompt(2, SENSITIVE, "p-1"));

    expect(alice.reply(2)).toEqual({
      jsonrpc: "2.0",
      id: 2,
      error: {
        code: -32000,
        message:
          "the message could not be checked for sensitive data and was not sent",
        data: { code: "REDACTION_FAILED" },
      },
    });
    expect(world.harness().received("session/prompt")).toEqual([]);
    expect(world.runtime.sessionFrames(SESSION).frames).toEqual([]);
    expect(leaks(logs)).toBe(false);
    expect(logs.join("\n")).toContain("session/prompt");

    alice.send(frames.listSessions(3));
    expect(world.harness().received("session/list")).toHaveLength(1);
  });

  /**
   * TEST_SCENARIO: The scan fails on a client's answer to an agent request.
   * The answer is dropped and not sent to the harness, and nothing is sent
   * back, since an answer has no one to answer it.
   */
  it("should drop an answer the scan fails on", () => {
    const { world, alice } = openSession();
    world.harness().emit(frames.requestPermission(7, SESSION));
    redaction.failing = true;

    alice.send({
      jsonrpc: "2.0",
      id: 7,
      result: {
        outcome: { outcome: "selected", optionId: "allow" },
        note: SENSITIVE,
      },
    });

    expect(world.harness().answersTo(7)).toEqual([]);
    expect(alice.reply(7)).toBeUndefined();
  });

  /**
   * TEST_SCENARIO: Two prompts and a cancel are sent in a row with numbers in
   * the prompts. The runtime handles them in the order sent, so the harness
   * gets the first prompt and then the cancel, and the second prompt waits
   * behind the first.
   */
  it("should keep two prompts and a cancel in the order sent", () => {
    const { world, alice } = openSession();

    alice.send(editablePrompt(2, SENSITIVE, "p-1"));
    alice.send(editablePrompt(3, SENSITIVE, "p-2"));
    alice.send({
      jsonrpc: "2.0",
      method: "session/cancel",
      params: { sessionId: SESSION },
    });

    expect(
      world
        .harness()
        .receivedMethods()
        .filter((m) => m === "session/prompt" || m === "session/cancel"),
    ).toEqual(["session/prompt", "session/cancel"]);
    expect(promptTextsOf(world.harness())).toEqual([REDACTED]);
    expect(
      alice.saw("platform/promptAccepted").map((f) => f.params),
    ).toMatchObject([{ promptId: "p-1" }, { promptId: "p-2" }]);
  });
});
