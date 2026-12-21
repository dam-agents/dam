/**
 * TEST_OVERVIEW: who may write in a Session. A Page Conversation takes a
 * prompt, a steer, a queue edit or a settings change only from the owner that
 * its key names, because its page shows every message as the owner's; every
 * other Session takes them from anyone, with a Sender or without.
 */
import { describe, expect, it } from "vitest";

import { takesSender } from "../../modules/acp/domain/page-conversation-writer.js";

const KEY = "page-conversation:a1:main:ada-sub";
const pageChat = { type: "page_conversation", threadTs: KEY };

describe("who writes in a Session", () => {
  // TEST_SCENARIO: Ada's key names her, so her own prompt goes into her page's chat.
  it("takes the owner that the key names", () => {
    expect(takesSender(pageChat, { sub: "ada-sub" })).toBe(true);
  });

  // TEST_SCENARIO: an editor, a frame with no stamped Sender, and a page chat whose key names nobody are all refused.
  it("refuses everyone else in a page's conversation", () => {
    expect(takesSender(pageChat, { sub: "ben-sub" })).toBe(false);
    expect(takesSender(pageChat, null)).toBe(false);
    expect(takesSender({ type: "page_conversation" }, { sub: "ada-sub" })).toBe(
      false,
    );
    expect(
      takesSender(
        { type: "page_conversation", threadTs: "C1:170.1" },
        { sub: "ada-sub" },
      ),
    ).toBe(false);
  });

  // TEST_SCENARIO: an ordinary chat, a page's blind prompt Session with the same key and a Session the store does not know take a prompt from anyone, also with no Sender, as before.
  it("takes anyone in every other Session", () => {
    expect(takesSender({ type: "regular" }, { sub: "ben-sub" })).toBe(true);
    expect(takesSender({ type: "artifact", threadTs: KEY }, null)).toBe(true);
    expect(takesSender({}, null)).toBe(true);
    expect(takesSender(undefined, { sub: "ben-sub" })).toBe(true);
  });
});
