import { describe, expect, it } from "vitest";

import { tailStart } from "../replay-tail.js";

/**
 * TEST_OVERVIEW: a tail of the newest frames must reach as far back for a
 * live Session, held a streamed chunk per frame, as for one read from its
 * Replay Log, where each message is one line; otherwise a reopened live
 * Session shows only its last few messages and the chat pages back at once.
 */

const update = (u: Record<string, unknown>) => ({
  line: JSON.stringify({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "s", update: u },
  }),
});

const chunks = (messageId: string, count: number) =>
  Array.from({ length: count }, () =>
    update({
      sessionUpdate: "agent_message_chunk",
      messageId,
      content: { type: "text", text: "x" },
    }),
  );

describe("the replay tail", () => {
  // TEST_SCENARIO: five replies streamed in ten chunks each: a tail of three counts three replies, not three chunks, and starts at the first chunk of the third reply from the end.
  it("counts a message's streamed chunks once", () => {
    const frames = ["m1", "m2", "m3", "m4", "m5"].flatMap((id) =>
      chunks(id, 10),
    );
    expect(tailStart(frames, 3)).toBe(20);
  });

  // TEST_SCENARIO: a tool call's updates still pull the cut back to the call itself, so the client never gets an update for a call it was not shown.
  it("keeps a tool call with its updates", () => {
    const frames = [
      ...chunks("m1", 2),
      update({ sessionUpdate: "tool_call", toolCallId: "t1" }),
      ...chunks("m2", 2),
      update({ sessionUpdate: "tool_call_update", toolCallId: "t1" }),
    ];
    expect(tailStart(frames, 2)).toBe(2);
  });

  // TEST_SCENARIO: a log holding fewer messages than the tail is replayed whole.
  it("replays a short log whole", () => {
    expect(tailStart([...chunks("m1", 5), ...chunks("m2", 5)], 3)).toBe(0);
  });
});
