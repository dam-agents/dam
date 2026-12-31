import { describe, expect, it, vi } from "vitest";
import { turnContinuedNotice } from "../../interrupted-turn-recovery.js";
import {
  createInMemoryUndeliveredStore,
  createWorld,
  frames,
  type Client,
  type World,
} from "./acp-world.js";

/**
 * TEST_OVERVIEW: When a prompt sent mid-turn is steered into the running turn.
 *
 * The harness takes a steer by aborting whatever the agent is generating, so a
 * steer that lands while the agent writes cuts its reply off and makes it start
 * over. The runtime therefore steers only at a steer point: right after the
 * agent's tool calls finish, before it writes again. A prompt sent while the
 * agent writes waits; if the turn ends first, it starts as the next turn.
 *
 * The text of a message that waits for a steer point is redacted when it
 * arrives, so the steer the harness gets holds placeholders and not the
 * personal data.
 */

const SESSION = "s-steer";
const STEER_METHOD = "_session/steering";

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

function uiPrompt(id: number, text: string) {
  return {
    jsonrpc: "2.0",
    id,
    method: "session/prompt",
    params: {
      sessionId: SESSION,
      prompt: [{ type: "text", text }],
      _meta: { platform: { promptId: `p${id}`, surface: "ui" } },
    },
  };
}

function update(update: Record<string, unknown>) {
  return {
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: SESSION, update },
  };
}

function promptTexts(frame: unknown): string[] {
  const prompt = (frame as { params?: { prompt?: { text?: string }[] } }).params
    ?.prompt;
  return (prompt ?? []).map((block) => block.text ?? "");
}

async function turnRunning(): Promise<{ world: World; bob: Client }> {
  const world = createWorld();
  const bob = world.connect();
  bob.send(frames.initialize(1));
  world.harness().replyTo("initialize", {
    _meta: { steering: { supported: true } },
  });
  bob.send(frames.newSession(2));
  world.harness().replyTo("session/new", { sessionId: SESSION });
  await settle();
  bob.send(uiPrompt(3, "My name is Petr, say hi."));
  await settle();
  return { world, bob };
}

describe("acp-runtime: steer points", () => {
  /**
   * TEST_SCENARIO: The agent is generating — from the turn's start, and while
   * it writes its reply. A steer now would abort it mid-sentence, so the
   * prompts must wait, and start as the next turn once the reply ends.
   */
  it("does not steer into a reply the agent is writing", async () => {
    const { world, bob } = await turnRunning();

    bob.send(uiPrompt(4, "and also this"));
    await settle();
    expect(world.harness().received(STEER_METHOD)).toEqual([]);

    world.harness().emit(frames.agentMessage(SESSION, "I'm here, Petr"));
    bob.send(uiPrompt(5, "your mother"));
    await settle();
    expect(world.harness().received(STEER_METHOD)).toEqual([]);

    world.harness().replyTo("session/prompt", { stopReason: "end_turn" });
    await settle();
    expect(world.harness().received("session/prompt")).toHaveLength(2);
    expect(world.harness().received(STEER_METHOD)).toEqual([]);
  });

  /**
   * TEST_SCENARIO: The agent is running a tool. The prompt must wait for the
   * tool to finish, then be steered at once — before the agent writes again —
   * so it reads the prompt next to the tool's result.
   */
  it("steers right after the agent's tool calls finish", async () => {
    const { world, bob } = await turnRunning();
    world.harness().emit(
      update({
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        status: "in_progress",
      }),
    );

    bob.send(uiPrompt(4, "I changed my mind"));
    await settle();
    expect(world.harness().received(STEER_METHOD)).toEqual([]);

    world.harness().emit(
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "completed",
      }),
    );
    await settle();
    expect(world.harness().received(STEER_METHOD)).toHaveLength(1);
  });

  /**
   * TEST_SCENARIO: Two messages wait while a tool runs. A later message may
   * change what an earlier one asked, so the agent must read them together:
   * the steer point after the tool takes both, as one steer carrying each in
   * the order they were sent.
   */
  it("steers everything waiting as one batch, in order", async () => {
    const { world, bob } = await turnRunning();
    world.harness().emit(
      update({
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        status: "in_progress",
      }),
    );

    bob.send(uiPrompt(4, "be grumpy"));
    bob.send(uiPrompt(5, "be funny"));
    await settle();
    world.harness().emit(
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "completed",
      }),
    );
    await settle();

    const steers = world.harness().received(STEER_METHOD);
    expect(steers).toHaveLength(1);
    expect(promptTexts(steers[0])).toEqual(["be grumpy", "be funny"]);
  });

  /**
   * TEST_SCENARIO: The agent writes a single reply with no tool call, so no
   * steer point comes. The messages that waited must start the next turn
   * together, as one prompt, and each sender is answered when it ends.
   */
  it("starts everything waiting as one turn when the reply ends", async () => {
    const { world, bob } = await turnRunning();
    world.harness().emit(frames.agentMessage(SESSION, "Hi Petr"));

    bob.send(uiPrompt(4, "be grumpy"));
    bob.send(uiPrompt(5, "be funny"));
    bob.send(uiPrompt(6, "and brief"));
    await settle();
    world.harness().replyTo("session/prompt", { stopReason: "end_turn" });
    await settle();

    const prompts = world.harness().received("session/prompt");
    expect(prompts).toHaveLength(2);
    expect(promptTexts(prompts[1])).toEqual([
      "be grumpy",
      "be funny",
      "and brief",
    ]);

    world.harness().replyTo("session/prompt", { stopReason: "end_turn" });
    await settle();
    for (const id of [4, 5, 6])
      expect(bob.reply(id)).toMatchObject({
        result: { stopReason: "end_turn" },
      });
  });

  /**
   * TEST_SCENARIO: Only messages typed in the chat batch. A prompt from
   * another surface — a channel, a schedule, the CLI — is its own turn.
   */
  it("keeps a prompt from another surface out of a batch", async () => {
    const { world, bob } = await turnRunning();
    world.harness().emit(frames.agentMessage(SESSION, "Hi Petr"));

    bob.send(frames.prompt(4, SESSION, "from the cli"));
    bob.send(uiPrompt(5, "be funny"));
    await settle();
    world.harness().replyTo("session/prompt", { stopReason: "end_turn" });
    await settle();

    const prompts = world.harness().received("session/prompt");
    expect(promptTexts(prompts[1])).toEqual(["from the cli"]);
  });

  /**
   * TEST_SCENARIO: The user asks to send a queued message now. It must be
   * steered at once, even while the agent writes — the user accepts the cut.
   */
  it("steers a message the user sends now, even mid-reply", async () => {
    const { world, bob } = await turnRunning();
    world.harness().emit(frames.agentMessage(SESSION, "I'm here, Petr"));
    bob.send(uiPrompt(4, "stop, do this instead"));
    await settle();
    expect(world.harness().received(STEER_METHOD)).toEqual([]);

    bob.send({
      jsonrpc: "2.0",
      id: 5,
      method: "platform/steerQueued",
      params: { sessionId: SESSION, promptId: "p4" },
    });
    await settle();
    expect(world.harness().received(STEER_METHOD)).toHaveLength(1);
  });

  /**
   * TEST_SCENARIO: Another Session of the agent sends a message while this
   * one runs a tool. The sender is a machine client that does not stay to
   * watch, so the message must not wait for a viewer: it is steered at the
   * next steer point like a typed one.
   */
  it("steers a message another Session sent", async () => {
    const { world } = await turnRunning();
    world.harness().emit(
      update({
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        status: "in_progress",
      }),
    );

    const sender = world.connect({ viewer: false });
    sender.send({
      jsonrpc: "2.0",
      id: 1,
      method: "session/prompt",
      params: {
        sessionId: SESSION,
        prompt: [{ type: "text", text: "the spec changed" }],
        _meta: { platform: { surface: "message" } },
      },
    });
    sender.disconnect();
    await settle();
    expect(world.harness().received(STEER_METHOD)).toEqual([]);

    world.harness().emit(
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "t1",
        status: "completed",
      }),
    );
    await settle();
    const steers = world.harness().received(STEER_METHOD);
    expect(steers).toHaveLength(1);
    expect(promptTexts(steers[0])).toEqual(["the spec changed"]);
    expect(world.harness().received("session/prompt")).toHaveLength(1);
  });
});

const SSN = "123-45-6789";
const PHONE = "415-555-0132";
const SENSITIVE = `ssn ${SSN}, call ${PHONE}`;
const REDACTED = "ssn [a social security number], call [a phone number]";

async function toolRunning(): Promise<{ world: World; bob: Client }> {
  const running = await turnRunning();
  running.world.harness().emit(
    update({
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      status: "in_progress",
    }),
  );
  return running;
}

async function toolFinished(world: World): Promise<void> {
  world.harness().emit(
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      status: "completed",
    }),
  );
  await settle();
}

describe("acp-runtime: steer points and personal data", () => {
  /**
   * TEST_SCENARIO: A typed message with a social security number and a phone
   * number waits for the tool to finish. The steer the harness gets holds the
   * placeholders, and the transcript holds neither number.
   */
  it("steers a waiting message with its personal data redacted", async () => {
    const { world, bob } = await toolRunning();

    bob.send(uiPrompt(4, SENSITIVE));
    await settle();
    await toolFinished(world);

    const steers = world.harness().received(STEER_METHOD);
    expect(steers).toHaveLength(1);
    expect(promptTexts(steers[0])).toEqual([REDACTED]);
    const logged = JSON.stringify(world.runtime.sessionFrames(SESSION).frames);
    expect(logged).not.toContain(SSN);
    expect(logged).not.toContain(PHONE);
  });

  /**
   * TEST_SCENARIO: A channel sends its own `_session/steering` request with
   * the numbers in its text. The request is redacted before it waits, so the
   * steer the harness gets holds the placeholders.
   */
  it("redacts the text of a steer a channel sends", async () => {
    const { world, bob } = await toolRunning();

    bob.send({
      jsonrpc: "2.0",
      id: 5,
      method: STEER_METHOD,
      params: {
        sessionId: SESSION,
        prompt: [{ type: "text", text: SENSITIVE }],
        _meta: { platform: { promptId: "steer-1", targetPromptId: "p3" } },
      },
    });
    await settle();
    await toolFinished(world);

    const steers = world.harness().received(STEER_METHOD);
    expect(steers).toHaveLength(1);
    expect(promptTexts(steers[0])).toEqual([REDACTED]);
  });
});

async function interruptedAtSteerPoint(
  afterSettle: () => void = () => {},
): Promise<{
  world: World;
  bob: Client;
  undelivered: ReturnType<typeof createInMemoryUndeliveredStore>;
}> {
  const undelivered = createInMemoryUndeliveredStore();
  const world = createWorld({
    steering: "interrupt",
    undeliveredPrompts: undelivered,
  });
  const bob = world.connect();
  bob.send(frames.initialize(1));
  world.harness().replyTo("initialize", {});
  bob.send(frames.newSession(2));
  world.harness().replyTo("session/new", { sessionId: SESSION });
  await settle();
  bob.send(uiPrompt(3, "Run three commands."));
  await settle();
  world.harness().emit(
    update({
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      status: "in_progress",
    }),
  );
  bob.send(uiPrompt(4, "Change of plan"));
  await settle();
  world.harness().emit(
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      status: "completed",
    }),
  );
  afterSettle();
  await vi.waitFor(
    () => expect(world.harness().received("session/cancel")).toHaveLength(1),
    { timeout: 4_000, interval: 20 },
  );
  return { world, bob, undelivered };
}

describe("acp-runtime: interrupt and continue, races in the gap", () => {
  /**
   * TEST_SCENARIO: The runtime cancelled the harness's turn to steer, but the
   * turn ended on its own before the cancel landed. The turn ends as the
   * harness said, the waiting message starts as the next turn without the
   * continuation notice, and no undelivered record is left behind.
   */
  it("starts the message as the next turn when the turn ends first", async () => {
    const { world, bob, undelivered } = await interruptedAtSteerPoint();

    world.harness().replyTo("session/prompt", { stopReason: "end_turn" });
    await settle();

    expect(bob.reply(3)).toMatchObject({ result: { stopReason: "end_turn" } });
    const prompts = world.harness().received("session/prompt");
    expect(prompts).toHaveLength(2);
    expect(promptTexts(prompts[1])).toEqual(["Change of plan"]);
    expect(undelivered.readFor(SESSION)).toEqual([]);
  });

  /**
   * TEST_SCENARIO: The person pressed Stop between the runtime's cancel and
   * the harness's answer. Stop must still stop: the turn ends cancelled, and
   * no continuation is sent in its place.
   */
  it("lets a person's Stop in the gap end the turn", async () => {
    const { world, bob, undelivered } = await interruptedAtSteerPoint();

    bob.send({
      jsonrpc: "2.0",
      method: "session/cancel",
      params: { sessionId: SESSION },
    });
    world.harness().replyTo("session/prompt", { stopReason: "cancelled" });
    await settle();

    expect(bob.reply(3)).toMatchObject({ result: { stopReason: "cancelled" } });
    const prompts = world.harness().received("session/prompt");
    expect(prompts.map((p) => promptTexts(p).at(-1))).not.toContain(
      turnContinuedNotice({ toolCall: false, reply: "" }),
    );
    expect(undelivered.readFor(SESSION)).toEqual([]);
  });

  /**
   * TEST_SCENARIO: The harness exited after the runtime's cancel and before it
   * took the waiting message. The message was never delivered, so it must be
   * recorded as undelivered, once, for the person to send again.
   */
  it("records the message once when the harness exits in the gap", async () => {
    const { world, undelivered } = await interruptedAtSteerPoint();

    world.harness().exit();
    await settle();

    const texts = undelivered
      .readFor(SESSION)
      .flatMap((p) => p.blocks)
      .map((block) => (block as { text?: string }).text);
    expect(texts.filter((text) => text === "Change of plan")).toHaveLength(1);
  });

  /**
   * TEST_SCENARIO: The quiet window's timer measures its own deadline, and it
   * can come due while the clock the runtime reads still says the window is
   * open by a millisecond or two. The window ends with the timer that opened
   * it, so the steer goes at the steer point that timer marks. The test holds
   * the clock back once the window is open, which no timer can make up for.
   */
  it("steers when the clock lags the quiet window's timer", async () => {
    const clock = Date.now.bind(Date);
    let lag = 0;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => clock() - lag);
    try {
      const { world } = await interruptedAtSteerPoint(() => {
        lag = 50;
      });
      expect(world.harness().received("session/cancel")).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  /**
   * TEST_SCENARIO: The harness refuses the continuing prompt for a moment
   * while it finishes the cancel. The runtime asks again, and once the
   * harness takes it, the turn goes on as one turn: the message joins it,
   * and the client's prompt ends as the continued turn ends.
   */
  it("asks again when the harness refuses the continuing prompt", async () => {
    const { world, bob } = await interruptedAtSteerPoint();

    world.harness().replyTo("session/prompt", { stopReason: "cancelled" });
    await settle();
    expect(world.harness().received("session/prompt")).toHaveLength(2);
    world.harness().refuseTo("session/prompt", {
      code: -32000,
      message: "the previous turn is still being cancelled",
    });
    await vi.waitFor(
      () => expect(world.harness().received("session/prompt")).toHaveLength(3),
      { timeout: 4_000, interval: 20 },
    );

    const prompts = world.harness().received("session/prompt");
    expect(promptTexts(prompts[2])).toEqual([
      "Change of plan",
      turnContinuedNotice({ toolCall: false, reply: "" }),
    ]);
    world.harness().emit(frames.agentMessage(SESSION, "Understood."));
    world.harness().replyTo("session/prompt", { stopReason: "end_turn" });
    await settle();

    expect(bob.reply(3)).toMatchObject({ result: { stopReason: "end_turn" } });
    expect(bob.reply(4)).toMatchObject({ result: { stopReason: "end_turn" } });
  });
});
