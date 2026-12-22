import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  contentHostApp,
  createBrowserStreamApp,
  STREAM_FRAME_SCRIPT,
  STREAM_FRAME_SCRIPT_NAME,
} from "../../apps/api-server/routes/browser-stream.js";

// TEST_OVERVIEW: The browser panel frames the stream client, which the api-server serves on the content host at /api/public/browser-stream/<agent>/. The client draws what an Agent's machine sends, so its page is not the app's: it is held to its own directory, framable by the app of its address set alone, and keeps nothing an artifact on the same host could read.

const CONTENT = "https://content.example.test";
const UI = "https://app.example.test";

describe("browser stream page", () => {
  const root = mkdtempSync(join(tmpdir(), "stream-web-"));
  writeFileSync(
    join(root, "index.html"),
    '<!doctype html><title>stream</title><script type="module" src="./assets/client.js"></script>',
  );
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "assets", "client.js"), "export {};");
  const stream = createBrowserStreamApp({
    contentBaseUrl: CONTENT,
    uiBaseUrl: UI,
    viewerOrigin: async (ticket, id) => {
      if (id !== "agent-1") return null;
      if (ticket === "ticket") return UI;
      if (ticket === "alias-ticket") return "https://alias.example.test";
      return null;
    },
    root,
  });
  const at = (path: string) =>
    stream.request(
      `${CONTENT}/api/public/browser-stream/agent-1/${path}${path.includes("?") ? "&" : "?"}token=ticket`,
    );
  const directivesOf = (res: Response) =>
    (res.headers.get("Content-Security-Policy") ?? "").split("; ");

  // TEST_SCENARIO: the panel's frame is on another origin than the app, so the page names the app as the one page that may frame it and sends no header that forbids framing. A file outside the page's directory is not served.
  it("serves the page, framable by the app of its address set only", async () => {
    const res = await at("index.html");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<title>stream</title>");
    expect(directivesOf(res)).toContain(`frame-ancestors ${UI}`);
    expect(res.headers.get("X-Frame-Options")).toBeNull();
    expect((await at("..%2F..%2Fetc%2Fpasswd")).status).toBe(404);
  });

  // TEST_SCENARIO: a directory address must not fall through to the original unmodified index file. Both entry points require the ticket and inject the storage guard; the ticket names the permitted app alias, never an arbitrary query parameter.
  it("guards directory aliases and uses the ticket's viewer origin", async () => {
    for (const path of ["", "index.html"]) {
      const valid = await at(path);
      expect(valid.status).toBe(200);
      expect(await valid.text()).toContain(STREAM_FRAME_SCRIPT_NAME);
      const invalid = await stream.request(
        `${CONTENT}/api/public/browser-stream/agent-1/${path}?token=unknown`,
      );
      expect(invalid.status).toBe(401);
      expect(await invalid.text()).not.toContain("<script");
    }
    const alias = await stream.request(
      `${CONTENT}/api/public/browser-stream/agent-1/index.html?token=alias-ticket`,
    );
    expect(directivesOf(alias)).toContain(
      "frame-ancestors https://alias.example.test",
    );
    expect(alias.headers.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
    expect((await at("src/index.html")).status).toBe(404);
    expect((await at("assets/index.html")).status).toBe(404);
  });

  // TEST_SCENARIO: the Agent writes every message the client reads, and one of them can name a `javascript:` address or an outside one. The page and each of the client's files run scripts only from the stream's own directory and reach only the stream, so neither that message nor a script an artifact published on the content host is run. The page gets no microphone or camera, and keeps the clipboard that pasting needs.
  it("holds the page and the client's files to the stream's own directory", async () => {
    const own = `${CONTENT}/api/public/browser-stream/`;
    for (const file of ["index.html", "assets/client.js"]) {
      const directives = directivesOf(await at(file));
      expect(directives).toContain("default-src 'none'");
      expect(directives).toContain(`script-src ${own} blob:`);
      expect(directives).toContain(
        `connect-src ${own} wss://content.example.test/api/public/browser-stream/`,
      );
      expect(directives).toContain(`img-src ${own} data: blob:`);
      expect(directives).toContain("frame-src 'none'");
      expect(directives.join("; ")).not.toMatch(
        /script-src[^;]*('self'|unsafe)/,
      );
      expect(directives.some((d) => d.startsWith("sandbox"))).toBe(false);
    }
    const permissions =
      (await at("index.html")).headers.get("Permissions-Policy") ?? "";
    for (const feature of ["camera", "microphone"])
      expect(permissions).toContain(`${feature}=()`);
    expect(permissions).not.toContain("clipboard");
    expect((await at("index.html")).headers.get("Cache-Control")).toContain(
      "no-store",
    );
  });

  // TEST_SCENARIO: artifacts run an Agent's code on the content host too, so the page must leave nothing there. It runs the platform's frame script before the client's own, and that script replaces the cookie jar and both storages before the client writes its credential and settings.
  it("runs the frame script before the client", async () => {
    const html = await (await at("index.html")).text();
    const frame = html.indexOf(`src="./${STREAM_FRAME_SCRIPT_NAME}"`);
    expect(frame).toBeGreaterThan(-1);
    expect(frame).toBeLessThan(html.indexOf("./assets/client.js"));
    const script = await at(STREAM_FRAME_SCRIPT_NAME);
    expect(script.headers.get("Content-Type")).toContain("text/javascript");
    expect(await script.text()).toBe(STREAM_FRAME_SCRIPT);
  });

  // TEST_SCENARIO: the client stores its credential in a cookie and its settings in storage, and counts its own reloads there. In the frame script's hands the cookie is never kept, what the client stores is read back after a reload of the same frame, and nothing reaches the storage other pages of the host share.
  it("keeps the client's storage in the frame and its cookie nowhere", () => {
    const shared = new Map<string, string>();
    const frame = (name: string) => {
      const window = {
        name,
        localStorage: { setItem: (k: string, v: string) => shared.set(k, v) },
      } as unknown as Record<string, unknown> & { name: string };
      const document = {} as { cookie: string };
      new Function("window", "document", STREAM_FRAME_SCRIPT)(window, document);
      return {
        window,
        document,
        local: window.localStorage as Storage,
        session: window.sessionStorage as Storage,
      };
    };
    const first = frame("");
    first.document.cookie = "selkies_token=secret";
    expect(first.document.cookie).toBe("");
    first.local.setItem("prefix_framerate", "30");
    first.session.setItem("__selkiesAuthReloadChain", "1");
    expect(first.local.length).toBe(1);
    expect(first.local.key(0)).toBe("prefix_framerate");
    const listed: string[] = [];
    for (const key in first.local)
      if (Object.hasOwnProperty.call(first.local, key)) listed.push(key);
    expect(listed).toEqual(["prefix_framerate"]);
    expect(shared.size).toBe(0);

    const reloaded = frame(first.window.name);
    expect(reloaded.local.getItem("prefix_framerate")).toBe("30");
    expect(reloaded.session.getItem("__selkiesAuthReloadChain")).toBe("1");
    reloaded.local.removeItem("prefix_framerate");
    expect(frame(reloaded.window.name).local.getItem("prefix_framerate")).toBe(
      null,
    );
    expect(frame("a name of another page").local.length).toBe(0);
  });

  // TEST_SCENARIO: the content host answers for artifacts and for the stream page, each with its own policy: a request under the stream's directory never gets an artifact's answer, and an artifact's address never gets the stream page.
  it("answers only under its own directory on the content host", async () => {
    const host = contentHostApp({
      stream,
      artifacts: { fetch: () => new Response("artifact") },
    });
    const page = await host.fetch(
      new Request(
        `${CONTENT}/api/public/browser-stream/agent-1/index.html?token=ticket`,
      ),
    );
    expect(await page.text()).toContain("<title>stream</title>");
    const artifact = await host.fetch(new Request(`${CONTENT}/a/slug`));
    expect(await artifact.text()).toBe("artifact");
  });
});
