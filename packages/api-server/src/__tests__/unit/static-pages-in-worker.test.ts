// TEST_OVERVIEW: Static pages are drawn in a thread of their own. An Agent chooses the text, and some texts take a parser minutes, so the server never waits for one: the page is refused as taking too long, and the pages after it are drawn as usual.
import { describe, expect, it } from "vitest";

import { createStaticPagesInWorker } from "../../modules/artifact-library/infrastructure/static-pages-in-worker.js";

const pages = createStaticPagesInWorker({
  entry: new URL("../../static-page-worker.ts", import.meta.url),
  execArgv: ["--import", "tsx"],
})({ insideHosts: ["*.inside.test"], leaving: "/leaving", self: "" });

describe("static pages in a thread of their own", () => {
  // TEST_SCENARIO: the thread answers what the drawing itself would: the problems of a page, and the page without them.
  it("checks and draws a page", async () => {
    const source = '<a href="https://git.inside.test/">a</a><script>1</script>';
    expect(await pages.check("html", source)).toMatchObject([
      { kind: "script", line: 1 },
    ]);
    const html = await pages.render("html", source, {
      title: "T",
      fileName: "a.html",
    });
    expect(html).toContain('<a href="https://git.inside.test/"');
    expect(html).not.toContain("<script");
  }, 30_000);

  // TEST_SCENARIO: a long Markdown table takes the parser minutes. While it is read, the server's own loop goes on, and after its time is up the next page is drawn by a new thread.
  it("gives up on a page that takes too long, without stopping the server", async () => {
    const table = `|a|b|\n|-|-|\n${"|1|2|\n".repeat(40_000)}`;
    let ticks = 0;
    const ticking = setInterval(() => {
      ticks += 1;
    }, 50);
    const problems = await pages.check("markdown", table);
    clearInterval(ticking);
    expect(problems).toMatchObject([{ kind: "too-slow" }]);
    expect(ticks).toBeGreaterThan(20);
    expect(await pages.check("markdown", "# Fine")).toEqual([]);
  }, 40_000);
});
