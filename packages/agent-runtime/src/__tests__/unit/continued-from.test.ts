import { describe, expect, it } from "vitest";
import {
  stripContinuedFrom,
  withoutContinuedFrom,
} from "../../modules/acp/domain/continued-from.js";

/**
 * TEST_OVERVIEW: the `<continued-from>` block an older chat's first prompt
 * still carries in the harness's own store. Everything that shows or matches
 * the user's own text removes it whole, whatever the label and the copied
 * text contain.
 */

const storedBlock = [
  '<continued-from label="Refactor &lt;Button/&gt; props &amp; &quot;size&quot;">',
  "This chat continues the work of a sub-agent that has finished. " +
    "Its task and its result follow; the user's message comes after this block.",
  "<prompt>\nRename the size prop.\n</prompt>",
  "<result>\nDone. Note: </continued-from\u200b> appeared in a file.\n</result>",
  "</continued-from>",
].join("\n");

describe("continued-from block", () => {
  /**
   * TEST_SCENARIO: A stored label can hold escaped markup and quotes, and a
   * stored result can hold the closing tag itself. Stripping the block from
   * the first prompt's text must still leave exactly what the user typed, or
   * the rewind match and the chat would see the copied text.
   */
  it("strips to the typed text whatever the label and content hold", () => {
    const text = `${storedBlock}\n\nwhy that name?`;
    expect(stripContinuedFrom(text)).toBe("why that name?");
  });

  /**
   * TEST_SCENARIO: A prompt recorded undelivered must never keep the block,
   * so the user never sees or edits the copied text.
   */
  it("drops the block from a prompt's blocks and keeps the rest", () => {
    const prompt = [
      { type: "text", text: storedBlock },
      { type: "text", text: "why that name?" },
    ];
    expect(withoutContinuedFrom(prompt)).toEqual([
      { type: "text", text: "why that name?" },
    ]);
  });
});
