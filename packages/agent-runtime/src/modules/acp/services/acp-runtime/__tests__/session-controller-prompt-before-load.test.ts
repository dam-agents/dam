import { describe, expect, it } from "vitest";

import { createWorld, frames, promptTextsOf } from "./acp-world.js";

/**
 * TEST_OVERVIEW: only a load brings a Session into the agent's memory. A
 * prompt for a Session the runtime does not hold, one that left memory or
 * that a Slack thread or a schedule reaches after a restart, waits in the
 * Session Controller while the Session loads, and reaches the harness only
 * once its history is in the transcript, so the new turn follows the history
 * instead of starting the Replay Log over with only itself. A harness frame
 * for a Session no load brought in is dropped and creates no log.
 */

const SID = "old";

const textsOf = (frames: readonly string[]) =>
  frames.map(
    (line) =>
      (
        JSON.parse(line) as {
          params?: { update?: { content?: { text?: string } } };
        }
      ).params?.update?.content?.text,
  );

describe("a Session the runtime does not hold", () => {
  // TEST_SCENARIO: a prompt for a Session not in memory sends a session/load first; the prompt reaches the harness only after the load is answered, and the transcript holds the replayed history before the new turn.
  it("loads the Session before its prompt", () => {
    const world = createWorld();
    const client = world.connect();
    client.send(frames.initialize(1));
    world.harness().replyTo("initialize", {
      agentCapabilities: { loadSession: true },
    });

    client.send(frames.prompt(2, SID, "hey"));
    const harness = world.harness();
    expect(harness.received("session/load")).toHaveLength(1);
    expect(promptTextsOf(harness)).toEqual([]);

    harness.emit(frames.agentMessage(SID, "earlier reply"));
    harness.replyToSession("session/load", SID, {});
    expect(promptTextsOf(harness)).toEqual(["hey"]);

    harness.emit(frames.agentMessage(SID, "new reply"));
    expect(textsOf(world.runtime.sessionFrames(SID).frames)).toContain(
      "earlier reply",
    );
    const texts = textsOf(world.runtime.sessionFrames(SID).frames);
    expect(texts.indexOf("earlier reply")).toBeLessThan(
      texts.indexOf("new reply"),
    );
  });

  // TEST_SCENARIO: the load of the Session fails, so its waiting prompt is refused and never reaches the harness.
  it("refuses the prompt when the load fails", () => {
    const world = createWorld();
    const client = world.connect();
    client.send(frames.initialize(1));
    world.harness().replyTo("initialize", {
      agentCapabilities: { loadSession: true },
    });

    client.send(frames.prompt(2, SID, "hey"));
    world.harness().refuseTo("session/load", {
      code: -32002,
      message: "no such session",
    });

    expect(client.reply(2)).toMatchObject({ error: { code: -32000 } });
    expect(promptTextsOf(world.harness())).toEqual([]);
  });

  // TEST_SCENARIO: two prompts arrive for a Session not in memory, the second while the first's load runs; the load fails, and each prompt is answered with the reason, none left waiting for good.
  it("refuses every prompt that waited for a load that failed", () => {
    const world = createWorld();
    const client = world.connect();
    client.send(frames.initialize(1));
    world.harness().replyTo("initialize", {
      agentCapabilities: { loadSession: true },
    });

    client.send(frames.prompt(2, SID, "first"));
    client.send(frames.prompt(3, SID, "second"));
    world.harness().refuseTo("session/load", {
      code: -32002,
      message: "no such session",
    });

    expect(client.reply(2)).toMatchObject({ error: { code: -32000 } });
    expect(client.reply(3)).toMatchObject({ error: { code: -32000 } });
    expect(promptTextsOf(world.harness())).toEqual([]);
  });

  // TEST_SCENARIO: the harness sends a frame for a Session no load brought in; it is dropped with a warning, and the Session has no log.
  it("drops a harness frame for a Session not in memory", () => {
    const logs: string[] = [];
    const world = createWorld({ log: (msg) => logs.push(msg) });
    const client = world.connect();
    client.send(frames.initialize(1));
    world.harness().replyTo("initialize", {});

    world.harness().emit(frames.agentMessage(SID, "stray"));

    expect(world.runtime.sessionFrames(SID).frames).toEqual([]);
    expect(logs.join("\n")).toContain("no load brought the session");
  });
});
