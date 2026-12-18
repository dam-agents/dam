// TEST_OVERVIEW: The publish check of an interactive page. A public snapshot of
// TEST_OVERVIEW: the page has its HTML and its page data and no agent, so the
// TEST_OVERVIEW: check refuses a version whose snapshot would break for sure and
// TEST_OVERVIEW: warns about agent calls while the page loads, which work live
// TEST_OVERVIEW: and stay empty in the snapshot. It also warns once about a page
// TEST_OVERVIEW: that holds a conversation, whose chat works only for the owner
// TEST_OVERVIEW: in the app on a sealed page. It reads the page's scripts and
// TEST_OVERVIEW: inline handlers and never runs them.
import { describe, expect, it } from "vitest";

import { checkInteractivePage } from "../../modules/artifact-library/domain/page-check.js";
import { scanPageScripts } from "../../modules/artifact-library/infrastructure/page-script-scanner.js";

const PIECES = [
  "toc.json",
  "sections/intro.md",
  "chapters/one.md",
  "report.md",
];

function verdict(html: string, pieces: readonly string[] = PIECES) {
  const result = checkInteractivePage(scanPageScripts(html), pieces);
  return {
    verdict:
      result.blocking.length > 0
        ? "block"
        : result.warnings.length > 0
          ? "warn"
          : "pass",
    messages: [...result.blocking, ...result.warnings].map((f) => f.message),
  };
}

const page = (script: string, body = "") =>
  `<!doctype html><html><head></head><body>${body}<script>${script}</script></body></html>`;

describe("the publish check — pages whose snapshot works", () => {
  it.each<[string, string]>([
    [
      "reads its sections by literal name",
      page(
        `platform.data.get("sections/intro.md").then((t) => { document.body.textContent = t; });`,
      ),
    ],
    [
      "builds chapter names at runtime under a published prefix",
      page(
        `platform.data.json("toc.json").then((toc) => toc.forEach((c) => platform.data.get("chapters/" + c.id + ".md")));`,
      ),
    ],
    [
      "saves and asks the agent only on a click",
      page(
        `platform.data.get("report.md");
         document.getElementById("s").onclick = () => platform.request({ method: "PUT", path: "/notes", body: "x" });
         document.getElementById("p").addEventListener("click", () => platform.sendPrompt("Refresh"));`,
        `<button id="s"></button><button id="p"></button>`,
      ),
    ],
    [
      "has only prompt buttons in inline handlers",
      `<button onclick="platform.sendPrompt('Apply')">Apply</button>`,
    ],
    [
      "checks for the bridge before using it",
      page(
        `if (typeof platform !== "undefined" && platform.live) platform.data.get("report.md");`,
      ),
    ],
    [
      "has an object key named platform",
      page(`const os = { platform: "linux" }; platform.data.get("report.md");`),
    ],
    [
      "checks for the bridge under a literal key",
      page(
        `if (window["platform"] && platform.live) platform.data.get("report.md");`,
      ),
    ],
    [
      "takes other names out of the window",
      page(`const { innerWidth } = window; platform.data.get("report.md");`),
    ],
    [
      "checks for the bridge on the right of a guard",
      page(
        `if (typeof window !== "undefined" && window.platform) platform.data.get("report.md");`,
      ),
    ],
    [
      "reads from the agent only after a person types",
      page(
        `platform.data.get("report.md");
         document.getElementById("q").addEventListener("input", (e) => platform.request({ method: "GET", path: "/search?q=" + e.target.value }));`,
      ),
    ],
  ])("passes a page that %s", (_name, html) => {
    expect(verdict(html).verdict).toBe("pass");
  });
});

describe("the publish check — pages it refuses", () => {
  /**
   * TEST_SCENARIO: A page written the way pages were before page data loads
   * everything from the agent's server when it opens. Its public snapshot
   * would be empty, so the version is refused with a message that says how
   * to move the content into page data.
   */
  it("refuses a page that loads from the agent and reads no page data", () => {
    const { verdict: v, messages } = verdict(
      page(
        `platform.request({ method: "GET", path: "/state" }).then((r) => render(r.body));`,
      ),
    );
    expect(v).toBe("block");
    expect(messages[0]).toMatch(/reads no page data/);
    expect(messages[0]).toMatch(/platform\.data\.get/);
  });

  it("refuses a load from the agent through a literal key on the window", () => {
    const { verdict: v, messages } = verdict(
      page(`window["platform"].request({ method: "GET", path: "/state" });`),
    );
    expect(v).toBe("block");
    expect(messages[0]).toMatch(/reads no page data/);
  });

  it("refuses a read disguised as POST while the page loads", () => {
    expect(
      verdict(
        page(
          `platform.request({ method: "POST", path: "/query", body: "{}" });`,
        ),
      ).verdict,
    ).toBe("block");
  });

  it("refuses a page that names page data nobody published", () => {
    const { verdict: v, messages } = verdict(
      page(`platform.data.get("figures/q3.json");`),
    );
    expect(v).toBe("block");
    expect(messages[0]).toMatch(/"figures\/q3\.json", which is not published/);
  });

  it("refuses runtime names under a prefix that holds no piece", () => {
    expect(
      verdict(
        page(`const id = location.hash; platform.data.get("appendix/" + id);`),
      ).verdict,
    ).toBe("block");
  });

  /**
   * TEST_SCENARIO: A page reaches the bridge in a way the check cannot follow:
   * under a computed global name, through a renamed window, stored in a
   * variable, as a function value, or taken out of the window by
   * destructuring. The check could not see what such a page asks, so it
   * refuses it and says to call platform.… directly.
   */
  it.each<[string, string]>([
    [
      "a computed global name",
      `const api = window["plat" + "form"]; api.request({ method: "GET", path: "/" });`,
    ],
    [
      "a renamed window",
      `!function (w) { w.platform.request({ method: "GET", path: "/r" }); }(window);`,
    ],
    [
      "the bridge stored in a variable",
      `const p = platform; p.data.get("report.md");`,
    ],
    [
      "a bridge function used as a value",
      `const send = platform.sendPrompt; send("x");`,
    ],
    [
      "a computed bridge function",
      `platform["req" + "uest"]({ method: "GET", path: "/" });`,
    ],
    [
      "a conversation through a renamed window",
      `!function (w) { w.platform.conversation("main").open(); }(window);`,
    ],
    [
      "the list of conversations through a renamed window",
      `!function (w) { w.platform.conversations(); }(window);`,
    ],
    [
      "a conversation function used as a value",
      `const chat = platform.conversation; chat("main").open();`,
    ],
    [
      "a new conversation through a renamed window",
      `!function (w) { w.platform.newConversation().open(); }(window);`,
    ],
    [
      "the new conversation function used as a value",
      `const start = platform.newConversation; start().send("Hello");`,
    ],
    [
      "the new conversation function taken out of the bridge",
      `const { newConversation } = platform; newConversation().open();`,
    ],
    [
      "the bridge taken out of the window by destructuring",
      `const { platform: p } = window; p.request({ method: "GET", path: "/" });`,
    ],
    [
      "a conversation taken out of the window by destructuring",
      `const { platform: { conversation } } = window; conversation("main").open();`,
    ],
    [
      "the bridge taken out of a renamed window",
      `!function (w) { const { platform: p } = w; p.conversations(); }(window);`,
    ],
    [
      "the bridge under a literal key on a renamed window",
      `!function (w) { w["platform"].conversation("main").open(); }(window);`,
    ],
    [
      "a global taken out of the window under a computed name",
      `const k = "plat" + "form"; const { [k]: p } = window; p.request({ method: "GET", path: "/" });`,
    ],
  ])("refuses %s", (_name, script) => {
    const { verdict: v, messages } = verdict(page(script));
    expect(v).toBe("block");
    expect(messages.join(" ")).toMatch(/Call the bridge directly/);
  });

  it("names the conversation calls among the calls to make directly", () => {
    const { messages } = verdict(
      page(`!function (w) { w.platform.conversation("ticket-42"); }(window);`),
    );
    expect(messages[0]).toMatch(
      /platform\.conversations\(\), platform\.newConversation\(\), platform\.conversation\(\.\.\.\)/,
    );
  });

  /**
   * TEST_SCENARIO: Browsers end a script at "</script" followed by anything up
   * to ">". A page that closes its script that way must still be read, or the
   * check would miss everything the script does.
   */
  it("reads a script whose end tag carries more than whitespace", () => {
    expect(
      verdict(`<script>platform.data.get("figures/q3.json");</script\t\n bar>`)
        .verdict,
    ).toBe("block");
  });

  it("still refuses the bridge passed in shorthand", () => {
    expect(verdict(page(`send({ platform });`)).verdict).toBe("block");
  });

  it("refuses a script it cannot read", () => {
    expect(verdict(page(`platform.data.get("report.md"`)).verdict).toBe(
      "block",
    );
  });
});

describe("the publish check — warnings", () => {
  /**
   * TEST_SCENARIO: A page shows its content from page data and adds a live
   * extra from the agent while it loads. Live, that works; in the snapshot
   * that part stays empty. The version is published with a warning that
   * names the call.
   */
  it("warns about a live extra loaded while the page opens", () => {
    const { verdict: v, messages } = verdict(
      page(
        `platform.data.json("toc.json");
         setTimeout(() => platform.request({ method: "GET", path: "/status" }), 5000);`,
      ),
    );
    expect(v).toBe("warn");
    expect(messages[0]).toMatch(/GET \/status/);
  });

  /**
   * TEST_SCENARIO: A page whose only call to the agent while it loads opens a
   * conversation, and that reads no page data. Its chat works only for the
   * owner in the app on a sealed page, and the snapshot shows it as not
   * available, so the page is not refused as one that loads from the agent.
   * It is published with one warning that says where the chat works and that
   * the page must show something when open rejects.
   */
  it("publishes a page that opens a conversation while it loads, with a warning", () => {
    const { verdict: v, messages } = verdict(
      page(
        `const chat = platform.conversation("main");
         chat.on("message", (m) => render(m));
         chat.open().then(showAll, (e) => showUnavailable(e.reason));`,
      ),
    );
    expect(v).toBe("warn");
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(
      /works only for the page's owner, in the app, on a sealed page/,
    );
    expect(messages[0]).toMatch(/open\(\) rejects/);
  });

  it.each<[string, string]>([
    [
      "lists its conversations",
      page(`platform.conversations().then((all) => render(all));`),
    ],
    [
      "lists its chats and starts a new one on a click",
      page(
        `platform.conversations().then((all) => render(all));
         document.getElementById("new").onclick = () => show(platform.newConversation());
         document.getElementById("list").onclick = (e) => show(platform.conversation(e.target.dataset.name));`,
        `<button id="new"></button><ul id="list"></ul>`,
      ),
    ],
    [
      "starts a new conversation while it loads",
      page(
        `const chat = platform.newConversation();
         chat.open().then(showAll, (e) => showUnavailable(e.reason));`,
      ),
    ],
    [
      "opens a conversation under a literal key on the window",
      page(`globalThis["platform"].conversation("main").open();`),
    ],
    [
      "holds two conversations and lists them on a click",
      page(
        `platform.data.get("report.md");
         platform.conversation("summary").open();
         platform.conversation("questions").open();
         document.getElementById("all").onclick = () => platform.conversations();`,
        `<button id="all"></button>`,
      ),
    ],
  ])("warns once about the chat of a page that %s", (_name, html) => {
    const { verdict: v, messages } = verdict(html);
    expect(v).toBe("warn");
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/holds a conversation with you/);
  });

  /**
   * TEST_SCENARIO: A page loads a script from one of the three library hosts
   * that a sealed page allows. The check cannot read the script, so it warns
   * that the snapshot runs it from the web.
   */
  it.each([
    "https://cdnjs.cloudflare.com/ajax/libs/d3/7.9.0/d3.min.js",
    "https://esm.sh/react@18",
    "https://cdn.tailwindcss.com",
    "//esm.sh/preact",
  ])("warns about a script from an allowed library host: %s", (src) => {
    const { verdict: v, messages } = verdict(
      `<script src="${src}"></script>` +
        page(`platform.data.get("report.md");`),
    );
    expect(v).toBe("warn");
    expect(messages[0]).toBe(
      `loads a script from ${src}; the check cannot read it, and the snapshot runs it from the web.`,
    );
  });

  /**
   * TEST_SCENARIO: A page loads a script from a host that a sealed page does
   * not allow, including one whose address only starts like an allowed host,
   * and one whose address does not parse. The warning says a sealed page
   * blocks it and names the three allowed hosts.
   */
  it.each([
    "https://cdn.example.com/lib.js",
    "https://cdnjs.cloudflare.com.evil.example/x.js",
    "http://esm.sh/react",
    "lib/local.js",
    "http://[bad/x.js",
  ])("warns that a sealed page blocks a script from %s", (src) => {
    const { verdict: v, messages } = verdict(
      `<script src="${src}"></script>` +
        page(`platform.data.get("report.md");`),
    );
    expect(v).toBe("warn");
    expect(messages[0]).toBe(
      `loads a script from ${src}; a sealed page blocks it. A sealed page loads scripts only from https://cdnjs.cloudflare.com, https://esm.sh, https://cdn.tailwindcss.com: move the script to one of them or put it into the page.`,
    );
  });

  it("ignores JSON and other data blocks", () => {
    expect(
      verdict(
        `<script type="application/json">{ "not": platform }</script>` +
          page(`platform.data.get("report.md");`),
      ).verdict,
    ).toBe("pass");
  });
});
