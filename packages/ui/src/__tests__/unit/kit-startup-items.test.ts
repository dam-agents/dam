// TEST_OVERVIEW: a kit's Startup Items are visible before create: the kit modal
// TEST_OVERVIEW: shows each one's command as a shell would read it, so the owner
// TEST_OVERVIEW: knows what will run.
import { describe, expect, test } from "vitest";

import { startupItemCommandLine } from "../../modules/starter-kits/lib/setup.js";

describe("startupItemCommandLine", () => {
  // TEST_SCENARIO: the modal shows the program and its arguments on one line; an argument with a space or a quote is quoted, so the line reads as the single words the program gets, and so is one that starts with `~`, which the program gets as written, never as the home; the command's own `~/` is the agent's home, so it shows as is.
  test("quotes only the words a shell would split", () => {
    expect(
      startupItemCommandLine({
        command: "~/bin/sd",
        args: ["control-room", "--port=5555"],
      }),
    ).toBe("~/bin/sd control-room --port=5555");
    expect(
      startupItemCommandLine({ command: "sh", args: ["-c", "it's on"] }),
    ).toBe(`sh -c 'it'\\''s on'`);
    expect(
      startupItemCommandLine({ command: "~/bin/watch", args: ["~/inbox"] }),
    ).toBe(`~/bin/watch '~/inbox'`);
  });
});
