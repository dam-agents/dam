// TEST_OVERVIEW: A return to a Session draws its conversation from the browser's copy before the load answers. A copy left while the agent worked, its last turn started and not ended, shows the agent working at once: a reply in progress keeps working, and a turn with no reply yet gets a working reply last. A copy whose last turn ended draws a finished conversation, unless the Session list shows the Session running.
import { describe, expect, it } from "vitest";

import { hasWorkingReply } from "../../modules/acp/session-projection.js";
import type { AcpUpdate } from "../../modules/acp/types.js";
import { projectReturn } from "../../modules/sessions/lib/project-lines.js";
import type { CachedLine } from "../../modules/sessions/lib/session-cache.js";
import type { Message } from "../../types.js";

const SID = "s";

const lastOf = (messages: Message[]) => messages[messages.length - 1];

const at = (update: Record<string, unknown>): CachedLine => ({
  update: update as unknown as AcpUpdate,
  frame: {},
});

const started = at({
  sessionUpdate: "platform_turn_started",
  sessionId: SID,
  turnId: "t1",
});
const ended = at({
  sessionUpdate: "platform_turn_ended",
  sessionId: SID,
  turnId: "t1",
});
const asked = at({
  sessionUpdate: "user_message_chunk",
  content: { type: "text", text: "hey there" },
});
const replying = at({
  sessionUpdate: "agent_message_chunk",
  messageId: "m1",
  content: { type: "text", text: "half a reply" },
});

describe("a return drawn from the browser's copy", () => {
  // TEST_SCENARIO: the user left while the agent wrote its reply; the list does not show the Session running yet. The reply shows working, last.
  it("keeps a reply in progress working", () => {
    const shown = projectReturn([started, asked, replying], {
      listedRunning: false,
    });
    const last = lastOf(shown);
    expect(last?.role).toBe("assistant");
    expect(last?.streaming).toBe(true);
    expect(hasWorkingReply(shown)).toBe(true);
  });

  // TEST_SCENARIO: the user left right after the turn started, before any reply. A working reply follows the prompt.
  it("adds a working reply after a prompt with no reply yet", () => {
    const shown = projectReturn([started, asked], { listedRunning: false });
    expect(shown.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(lastOf(shown)?.streaming).toBe(true);
    expect(hasWorkingReply(shown)).toBe(true);
  });

  // TEST_SCENARIO: the last turn ended before the user left; the conversation draws finished, with no working reply.
  it("draws a finished turn as finished", () => {
    const shown = projectReturn([started, asked, replying, ended], {
      listedRunning: false,
    });
    expect(shown.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(hasWorkingReply(shown)).toBe(false);
  });

  // TEST_SCENARIO: the last turn ended, but the list shows the Session running, as when a scheduled prompt started a turn while the user was away. A working reply shows last.
  it("shows working when the list says a new turn runs", () => {
    const shown = projectReturn([started, asked, replying, ended], {
      listedRunning: true,
    });
    expect(lastOf(shown)?.streaming).toBe(true);
    expect(hasWorkingReply(shown)).toBe(true);
  });

  // TEST_SCENARIO: a copy with no turn lines, from a runtime that writes none, follows the list alone, as before.
  it("follows the list for a copy with no turn lines", () => {
    expect(
      hasWorkingReply(
        projectReturn([asked, replying], { listedRunning: false }),
      ),
    ).toBe(false);
  });
});
