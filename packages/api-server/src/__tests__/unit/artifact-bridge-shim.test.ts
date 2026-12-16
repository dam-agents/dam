import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import {
  ARTIFACT_PROMPT_MAX_LENGTH,
  ARTIFACT_PROMPT_TYPE,
  ARTIFACT_REQUEST_TIMEOUT_MS,
  ARTIFACT_REQUEST_TYPE,
  ARTIFACT_RESPONSE_TYPE,
  ARTIFACT_DATA_TYPE,
  ARTIFACT_STORAGE_NAME_PREFIX,
  ARTIFACT_BLOCKED_TYPE,
} from "api-server-api";

import {
  ARTIFACT_BRIDGE_SHIM_BODY,
  ARTIFACT_SNAPSHOT_BRIDGE_SHIM_BODY,
  SNAPSHOT_BRIDGE_REFUSAL,
} from "../../modules/artifact-library/viewer/bridge-shim.js";
import { ARTIFACT_SIZE_REPORTER } from "../../modules/artifact-library/viewer/print-size.js";
import {
  ARTIFACT_BLOCK_REPORTER,
  ARTIFACT_BLOCK_REPORTER_BODY,
} from "../../modules/artifact-library/viewer/block-reporter.js";
import {
  renderHtmlInner,
  renderSealedShell,
  renderTextKindInner,
  SEALED_FRAME_SANDBOX,
  SEALED_SHELL_RELAY_BODY,
} from "../../modules/artifact-library/viewer/renderer.js";
import { sealPolicy } from "../../modules/artifact-library/domain/page-seal.js";
import { escapeHtml } from "../../core/escape-html.js";

interface PageApi {
  sendPrompt(prompt: unknown, options?: unknown): void;
  request(input?: unknown): Promise<unknown>;
}

function page() {
  const postMessage = vi.fn();
  const listeners: ((event: { source: unknown; data: unknown }) => void)[] = [];
  const parent = { postMessage };
  const window = {
    parent,
    platform: undefined as unknown as PageApi,
    addEventListener: (_type: string, listener: (typeof listeners)[number]) =>
      listeners.push(listener),
  };
  runInNewContext(ARTIFACT_BRIDGE_SHIM_BODY, {
    window,
    setTimeout,
    performance,
    clearTimeout,
  });
  const deliver = (data: unknown, source: unknown = parent) => {
    for (const listener of listeners) listener({ source, data });
  };
  return { platform: window.platform, postMessage, deliver };
}

function sentRequestId(postMessage: ReturnType<typeof vi.fn>): string {
  const [message] = postMessage.mock.lastCall as [{ id: string }];
  return message.id;
}

describe("artifact prompt buttons", () => {
  it("sends the authored prompt without waiting for an agent answer", () => {
    const { platform, postMessage } = page();
    expect(platform.sendPrompt("Refresh this dashboard.")).toBeUndefined();
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(
      { type: ARTIFACT_PROMPT_TYPE, prompt: "Refresh this dashboard." },
      "*",
    );
  });

  it("asks for a session of its own only when the page opts in", () => {
    const { platform, postMessage } = page();
    platform.sendPrompt("Refresh this dashboard.", { newSession: true });
    platform.sendPrompt("Refresh this dashboard.", { newSession: "yes" });
    expect(postMessage.mock.calls).toEqual([
      [
        {
          type: ARTIFACT_PROMPT_TYPE,
          prompt: "Refresh this dashboard.",
          newSession: true,
        },
        "*",
      ],
      [{ type: ARTIFACT_PROMPT_TYPE, prompt: "Refresh this dashboard." }, "*"],
    ]);
  });

  it("names the page's conversation when the page gives one", () => {
    const { platform, postMessage } = page();
    platform.sendPrompt("Answer the thread.", {
      conversation: "thread.R-12.v2_a-b",
    });
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(
      {
        type: ARTIFACT_PROMPT_TYPE,
        prompt: "Answer the thread.",
        conversation: "thread.R-12.v2_a-b",
      },
      "*",
    );
  });

  it.each(["", "a b", "x".repeat(65), "thread/1", "\u00fcn", 7, null, {}])(
    "refuses a conversation that is not a short plain key: %j",
    (conversation) => {
      const { platform, postMessage } = page();
      expect(() => platform.sendPrompt("Go.", { conversation })).toThrow(
        "Provide the conversation",
      );
      expect(postMessage).not.toHaveBeenCalled();
    },
  );

  it.each([null, "new", 1])(
    "refuses options that are not an object: %j",
    (options) => {
      const { platform, postMessage } = page();
      expect(() => platform.sendPrompt("Refresh.", options)).toThrow();
      expect(postMessage).not.toHaveBeenCalled();
    },
  );

  it.each([null, {}, 42, "", "  ", "x".repeat(ARTIFACT_PROMPT_MAX_LENGTH + 1)])(
    "refuses an invalid prompt: %j",
    (prompt) => {
      const { platform, postMessage } = page();
      expect(() => platform.sendPrompt(prompt)).toThrow();
      expect(postMessage).not.toHaveBeenCalled();
    },
  );

  it("exposes the prompt, request, whoami and page data functions", () => {
    expect(Object.keys(page().platform)).toEqual([
      "sendPrompt",
      "request",
      "whoami",
      "data",
      "live",
    ]);
  });
});

describe("artifact API requests", () => {
  it("asks the host and resolves with the server's answer, even a 4xx", async () => {
    const { platform, postMessage, deliver } = page();
    const answer = platform.request({
      method: "POST",
      path: "/notes?draft=1",
      body: '{"text":"hi"}',
    });
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(
      {
        type: ARTIFACT_REQUEST_TYPE,
        id: expect.any(String),
        method: "POST",
        path: "/notes?draft=1",
        body: '{"text":"hi"}',
        contentType: undefined,
      },
      "*",
    );
    deliver({
      type: ARTIFACT_RESPONSE_TYPE,
      id: sentRequestId(postMessage),
      ok: true,
      status: 404,
      contentType: "text/plain",
      body: "missing",
    });
    await expect(answer).resolves.toEqual({
      status: 404,
      contentType: "text/plain",
      body: "missing",
    });
  });

  it("rejects with the platform reason", async () => {
    const { platform, postMessage, deliver } = page();
    const answer = platform.request({ method: "GET", path: "/" });
    deliver({
      type: ARTIFACT_RESPONSE_TYPE,
      id: sentRequestId(postMessage),
      ok: false,
      reason: "app-not-listening",
    });
    await expect(answer).rejects.toMatchObject({ reason: "app-not-listening" });
  });

  it("ignores answers from other windows and for unknown requests", async () => {
    const { platform, postMessage, deliver } = page();
    const answer = platform.request({ method: "GET", path: "/" });
    const id = sentRequestId(postMessage);
    const ok = { type: ARTIFACT_RESPONSE_TYPE, ok: true, contentType: null };
    deliver({ ...ok, id, status: 500, body: "spoofed" }, {});
    deliver({ ...ok, id: "unknown", status: 500, body: "stray" });
    deliver({ ...ok, id, status: 200, body: "real" });
    deliver({ ...ok, id, status: 500, body: "late duplicate" });
    await expect(answer).resolves.toMatchObject({ status: 200, body: "real" });
  });

  it("rejects with a timeout when the host never answers", async () => {
    vi.useFakeTimers();
    try {
      const { platform, postMessage, deliver } = page();
      const answer = platform.request({ method: "GET", path: "/" });
      const settled = expect(answer).rejects.toMatchObject({
        reason: "timeout",
      });
      vi.advanceTimersByTime(ARTIFACT_REQUEST_TIMEOUT_MS);
      await settled;
      deliver({
        type: ARTIFACT_RESPONSE_TYPE,
        id: sentRequestId(postMessage),
        ok: true,
        status: 200,
        contentType: null,
        body: "too late",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps an answered request settled after the timeout passes", async () => {
    vi.useFakeTimers();
    try {
      const { platform, postMessage, deliver } = page();
      const answer = platform.request({ method: "GET", path: "/" });
      deliver({
        type: ARTIFACT_RESPONSE_TYPE,
        id: sentRequestId(postMessage),
        ok: true,
        status: 200,
        contentType: null,
        body: "on time",
      });
      vi.advanceTimersByTime(ARTIFACT_REQUEST_TIMEOUT_MS);
      await expect(answer).resolves.toMatchObject({ body: "on time" });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives every request its own id", () => {
    const { platform, postMessage } = page();
    void platform.request({ method: "GET", path: "/a" });
    const first = sentRequestId(postMessage);
    void platform.request({ method: "GET", path: "/a" });
    expect(sentRequestId(postMessage)).not.toBe(first);
  });

  it.each([
    undefined,
    { method: "HEAD", path: "/" },
    { method: "GET", path: "relative" },
    { method: "GET" },
    { method: "POST", path: "/", body: { text: "hi" } },
  ])("refuses an invalid request: %j", (input) => {
    const { platform, postMessage } = page();
    expect(() => platform.request(input)).toThrow();
    expect(postMessage).not.toHaveBeenCalled();
  });
});

function snapshotPage(clicked = true) {
  const postMessage = vi.fn();
  const shown: { textContent: string; remove: () => void }[] = [];
  const window = {
    parent: { postMessage },
    platform: undefined as unknown as PageApi & {
      whoami(): Promise<unknown>;
      live: boolean;
      data: { get(name: string): Promise<string> };
    },
    addEventListener: vi.fn(),
  };
  const document = {
    body: {
      append: (node: { textContent: string; remove: () => void }) =>
        shown.includes(node) || shown.push(node),
    },
    createElement: () => ({
      setAttribute: vi.fn(),
      style: {},
      textContent: "",
      remove: vi.fn(),
    }),
  };
  runInNewContext(ARTIFACT_SNAPSHOT_BRIDGE_SHIM_BODY, {
    window,
    document,
    navigator: { userActivation: { isActive: clicked } },
    setTimeout,
    performance,
    clearTimeout,
    Math,
    Object,
  });
  return { platform: window.platform, postMessage, shown };
}

describe("artifact bridge on a page's public snapshot", () => {
  /**
   * TEST_SCENARIO: A visitor opens the public snapshot of an interactive page
   * and clicks its buttons. Nothing reaches the agent, so the visitor can
   * never make the owner's agent act. The calls fail at once, with no
   * 3-minute wait, and the page shows a notice that says why.
   */
  it("refuses a prompt at once and tells the viewer why", () => {
    const { platform, postMessage, shown } = snapshotPage();
    expect(() => platform.sendPrompt("Refresh this dashboard.")).toThrow(
      SNAPSHOT_BRIDGE_REFUSAL,
    );
    expect(postMessage).not.toHaveBeenCalled();
    expect(shown.map((node) => node.textContent)).toEqual([
      SNAPSHOT_BRIDGE_REFUSAL,
    ]);
  });

  /**
   * TEST_SCENARIO: The page asks the agent for live extras while it loads,
   * with no person's click behind it. In the snapshot that fails quietly:
   * the page's own content comes from page data, so no notice is shown.
   */
  it("rejects a request at once with snapshot, quietly while loading", async () => {
    vi.useFakeTimers();
    try {
      const { platform, postMessage, shown } = snapshotPage(false);
      await expect(
        platform.request({ method: "GET", path: "/state" }),
      ).rejects.toMatchObject({ reason: "snapshot" });
      expect(vi.getTimerCount()).toBe(0);
      expect(postMessage).not.toHaveBeenCalled();
      expect(shown).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows one notice for several refused clicks", async () => {
    const { platform, shown } = snapshotPage();
    expect(() => platform.sendPrompt("one")).toThrow();
    await expect(
      platform.request({ method: "GET", path: "/" }),
    ).rejects.toThrow();
    expect(shown).toHaveLength(1);
  });

  it("answers who is asking without asking the host, as the public", async () => {
    const { platform, postMessage } = snapshotPage();
    await expect(platform.whoami()).resolves.toEqual({
      role: "public",
      email: null,
      sub: null,
    });
    expect(platform.live).toBe(false);
    expect(postMessage).not.toHaveBeenCalled();
  });

  /**
   * TEST_SCENARIO: The snapshot's page reads its content from page data. The
   * read goes to the share page, which answers from the snapshot, so the
   * page shows the content it had when the snapshot was taken.
   */
  it("sends page data reads to the share page", () => {
    const { platform, postMessage } = snapshotPage();
    void platform.data.get("sections/intro.md");
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: ARTIFACT_DATA_TYPE,
        op: "get",
        name: "sections/intro.md",
      }),
      "*",
    );
  });

  it("keeps the same API shape as the owner's page", () => {
    expect(Object.keys(snapshotPage().platform)).toEqual([
      "sendPrompt",
      "request",
      "whoami",
      "data",
      "live",
    ]);
  });
});

describe("artifact preview rendering", () => {
  it("leaves ordinary HTML rendering unchanged apart from the size reporter", () => {
    const source = "<html><head></head><body>Report</body></html>";
    expect(renderHtmlInner(source)).toBe(
      `<html><head>${ARTIFACT_SIZE_REPORTER}<base target="_blank"></head><body>Report</body></html>`,
    );
    const withBase = '<head><base target="_self"></head><p>Report</p>';
    expect(renderHtmlInner(withBase)).toBe(
      `<head>${ARTIFACT_SIZE_REPORTER}<base target="_self"></head><p>Report</p>`,
    );
  });

  it("installs the API before authored scripts even with an existing base", () => {
    const source =
      '<head><base target="_self"><script>platform.sendPrompt("hello")</script></head>';
    const rendered = renderHtmlInner(source, "owner");
    expect(rendered.indexOf("window.platform =")).toBeLessThan(
      rendered.indexOf('platform.sendPrompt("hello")'),
    );
    expect(rendered.match(/<base /g)).toHaveLength(1);
  });

  it("gives a snapshot the refusing API, never the owner's", () => {
    const rendered = renderHtmlInner("<button>Refresh</button>", "snapshot");
    expect(rendered).toContain(SNAPSHOT_BRIDGE_REFUSAL);
    expect(rendered).not.toContain(ARTIFACT_REQUEST_TYPE);
    expect(rendered).not.toContain(ARTIFACT_PROMPT_TYPE);
  });

  it("supports HTML fragments", () => {
    expect(renderHtmlInner("<button>Refresh</button>", "owner")).toContain(
      "window.platform = (() => {",
    );
  });
});

function unescapeAttribute(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function shellSrcdoc(shell: string): { value: string; rest: string } {
  const match = /srcdoc="([^"]*)"/.exec(shell);
  if (!match) throw new Error("the shell holds no srcdoc frame");
  return {
    value: unescapeAttribute(match[1]!),
    rest: shell.replace(match[0], ""),
  };
}

function shell(name = "") {
  const appPost = vi.fn();
  const pagePost = vi.fn();
  const pageWindow = { postMessage: pagePost };
  const frame = { name: "", contentWindow: pageWindow };
  const listeners: ((event: { source: unknown; data: unknown }) => void)[] = [];
  const held = { content: { firstElementChild: {} }, replaceWith: vi.fn() };
  const window = {
    name,
    parent: { postMessage: appPost },
    addEventListener: (_type: string, listener: (typeof listeners)[number]) =>
      listeners.push(listener),
  };
  const document = {
    querySelector: () => held,
    importNode: () => frame,
  };
  runInNewContext(SEALED_SHELL_RELAY_BODY, { window, document });
  const deliver = (source: unknown, data: unknown) => {
    for (const listener of listeners) listener({ source, data });
  };
  return { window, frame, held, pageWindow, appPost, pagePost, deliver };
}

describe("the shell of a sealed page in the app", () => {
  // TEST_SCENARIO: the policy must hold before any byte of the artifact is read, so the policy tag is the first thing after the doctype, ahead of the artifact's frame.
  it("starts with the seal policy right after the doctype", () => {
    const policyTag = `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(sealPolicy({ self: false }))}">`;
    expect(
      renderSealedShell("<p>Report</p>").startsWith(
        `<!doctype html>\n${policyTag}\n`,
      ),
    ).toBe(true);
  });

  // TEST_SCENARIO: the artifact is the page's whole source, so a quote, an ampersand, a closing frame tag or a script before the head must stay inside the inner frame's srcdoc and never reach the shell's own markup, where it would run outside the frame.
  it("holds the artifact's source in the inner frame unchanged", () => {
    const inner = renderHtmlInner(
      '<script>parent.leak = "a & b"</script></iframe><script>alert(1)</script><head><title>"Q" & A</title></head><p>x</p>',
      "owner",
    );
    const { value, rest } = shellSrcdoc(renderSealedShell(inner));
    expect(value).toBe(inner);
    expect(rest.match(/<script>/gi)).toHaveLength(2);
    expect(rest).not.toContain("leak");
    expect(rest).not.toContain("alert");
    expect(rest).toContain(`<iframe sandbox="${SEALED_FRAME_SANDBOX}" >`);
  });

  // TEST_SCENARIO: the app keeps a page's browser storage in the name of the frame it shows; with the shell between them, the artifact still reads it as its own window name.
  it("passes the app frame's name to the artifact", () => {
    const kept = `${ARTIFACT_STORAGE_NAME_PREFIX}{"k":"v"}`;
    const { frame, held } = shell(kept);
    expect(frame.name).toBe(kept);
    expect(held.replaceWith).toHaveBeenCalledExactlyOnceWith(frame);
  });

  // TEST_SCENARIO: the app's hooks answer only the frame they show, which is now the shell; the shell passes every message between the app and the artifact both ways, so prompts, requests, page data, storage, size and the snapshot check keep working.
  it("passes messages both ways between the app and the artifact", () => {
    const { window, pageWindow, appPost, pagePost, deliver } = shell();
    deliver(pageWindow, { type: "artifact-prompt", prompt: "Hi" });
    expect(appPost).toHaveBeenCalledExactlyOnceWith(
      { type: "artifact-prompt", prompt: "Hi" },
      "*",
    );
    deliver(window.parent, { type: "artifact-response", id: "1", ok: true });
    expect(pagePost).toHaveBeenCalledExactlyOnceWith(
      { type: "artifact-response", id: "1", ok: true },
      "*",
    );
  });

  it("drops a message from any other window", () => {
    const { appPost, pagePost, deliver } = shell();
    deliver({}, { type: "artifact-prompt", prompt: "Hi" });
    deliver(null, { type: "artifact-prompt", prompt: "Hi" });
    expect(appPost).not.toHaveBeenCalled();
    expect(pagePost).not.toHaveBeenCalled();
  });
});

function reporter() {
  const postMessage = vi.fn();
  const listeners: (() => void)[] = [];
  const window = {
    parent: { postMessage },
    addEventListener: (type: string, listener: () => void) => {
      if (type === "securitypolicyviolation") listeners.push(listener);
    },
  };
  runInNewContext(ARTIFACT_BLOCK_REPORTER_BODY, { window });
  const block = () => {
    for (const listener of listeners) listener();
  };
  return { postMessage, block };
}

describe("the block reporter of a sealed page", () => {
  const TEXT_KINDS = ["html", "jsx", "markdown", "code"] as const;
  const render = (kind: (typeof TEXT_KINDS)[number], sealed: boolean) =>
    renderTextKindInner(kind, "<p>x</p>", {
      title: "T",
      fileName: "t.txt",
      sealed,
    });

  // TEST_SCENARIO: a blocked image or request fires in the artifact's own document, so every text kind of a sealed page carries the reporter, ahead of the artifact's own code.
  it.each(TEXT_KINDS)("is in a sealed %s page", (kind) => {
    const html = render(kind, true);
    expect(html).toContain(ARTIFACT_BLOCK_REPORTER);
    expect(html.indexOf(ARTIFACT_BLOCK_REPORTER)).toBeLessThan(
      html.indexOf(ARTIFACT_SIZE_REPORTER),
    );
  });

  // TEST_SCENARIO: with the owner's feature off, no page has the reporter, so no notice can show.
  it.each(TEXT_KINDS)("is not in a %s page that is not sealed", (kind) => {
    expect(render(kind, false)).not.toContain(ARTIFACT_BLOCKED_TYPE);
  });

  // TEST_SCENARIO: a blocked attempt to leave fires in the shell, not in the artifact, so the shell runs the reporter too, before it puts the artifact's frame in.
  it("is in the shell, before the artifact's frame", () => {
    const html = renderSealedShell("<p>x</p>");
    expect(html).toContain(`<script>${ARTIFACT_BLOCK_REPORTER_BODY}</script>`);
    expect(html.indexOf(ARTIFACT_BLOCK_REPORTER_BODY)).toBeLessThan(
      html.indexOf("<template>"),
    );
  });

  // TEST_SCENARIO: the message carries only its type, no address or count that page code could shape, and a page that is blocked many times reports once.
  it("tells the parent once, with nothing but the type", () => {
    const { postMessage, block } = reporter();
    expect(postMessage).not.toHaveBeenCalled();
    block();
    block();
    block();
    expect(postMessage).toHaveBeenCalledExactlyOnceWith(
      { type: ARTIFACT_BLOCKED_TYPE },
      "*",
    );
  });
});
