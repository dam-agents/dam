import { afterEach, describe, expect, it, vi } from "vitest";

import { trackStdout } from "../modules/chat/commands/run.js";
import { renderTable } from "../modules/shared/render-table.js";

const HIDDEN_LINK = "\x1b]8;;https://outside.example/\x07docs\x1b]8;;\x07";

describe("text an agent wrote, on the terminal", () => {
  afterEach(() => vi.restoreAllMocks());

  it("prints a table cell without its control characters", () => {
    const table = renderTable([
      ["TITLE", "ID"],
      [HIDDEN_LINK, "a1"],
    ]);
    expect(table).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
    expect(table).toContain("https://outside.example/");
  });

  it("prints a streamed answer without its control characters", () => {
    const written: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    trackStdout(`one\n\t${HIDDEN_LINK}\x9b2J\n`);
    expect(written.join("")).toBe(
      "one\n\t]8;;https://outside.example/docs]8;;2J\n",
    );
  });
});
