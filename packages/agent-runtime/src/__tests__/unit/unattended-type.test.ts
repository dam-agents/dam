/**
 * TEST_OVERVIEW: The runtime treats a session nobody watches apart: it drops
 * the session's own tool approval and lets its log leave memory once the
 * harness closes it. A messenger's, a schedule's and a page prompt's
 * sessions are such sessions; a chat, a CLI run and a Page Conversation are
 * attended, so a Page Conversation keeps its tool approval and asks as a chat
 * does.
 */
import { describe, expect, it } from "vitest";

import { unattendedType } from "../../modules/acp/domain/unattended-type.js";

describe("unattendedType", () => {
  // TEST_SCENARIO: a page's prompt Session runs with nobody watching, while the owner follows a page's conversation, so the two page types get opposite answers.
  it("counts a page's prompt Session as unattended and its conversation as attended", () => {
    expect(unattendedType("artifact")).toBe(true);
    expect(unattendedType("page_conversation")).toBe(false);
  });

  // TEST_SCENARIO: every other type keeps the answer it had, and a session with no type or a type the runtime does not know counts as attended.
  it("answers every other type as before", () => {
    for (const type of [
      "channel_slack",
      "channel_telegram",
      "schedule_cron",
      "schedule_once",
    ])
      expect(unattendedType(type)).toBe(true);
    for (const type of ["regular", "cli_run", "invocation", undefined, "x"])
      expect(unattendedType(type)).toBe(false);
  });
});
