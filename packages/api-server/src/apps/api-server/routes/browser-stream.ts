import { readFileSync } from "node:fs";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";

export const BROWSER_STREAM_PATH = "/api/public/browser-stream/";

const STREAM_PAGE_PREFIX = /^\/api\/public\/browser-stream\/[^/]+/;

export const BROWSER_STREAM_WEB_DIR =
  process.env.PLATFORM_BROWSER_STREAM_WEB_DIR ?? "selkies-web";

export const STREAM_FRAME_SCRIPT_NAME = "platform-frame.js";

/* UNIT_BOUNDARY_DESCRIPTION: the policy of the stream page. The stream client draws what an Agent's machine sends, and the Agent is root there, so every message the client reads is the Agent's to write. The page is therefore served from the content host, whose origin is not the app's, and is held to its own directory there: it runs scripts only from that directory, so a message cannot make it run one (a `javascript:` address is inline script) and no script an artifact published on the same host is loaded; it reaches only its own stream, over https and the socket; and it takes pictures only from itself or from data the client built, which is what a pointer image is. The client builds its workers and its sound module from its own code as blob and data addresses, so those are allowed as scripts. Only the app of the same address set may frame it. */
export function streamPagePolicy(opts: {
  contentBaseUrl: string;
  uiBaseUrl: string;
}): string {
  const origin = new URL(opts.contentBaseUrl).origin;
  const own = `${origin}${BROWSER_STREAM_PATH}`;
  const socket = own.replace(/^http/, "ws");
  return [
    "default-src 'none'",
    `script-src ${own} blob:`,
    `style-src ${own} 'unsafe-inline'`,
    `img-src ${own} data: blob:`,
    "media-src blob:",
    "font-src data:",
    `connect-src ${own} ${socket}`,
    "worker-src blob: data:",
    `manifest-src ${own}`,
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${new URL(opts.uiBaseUrl).origin}`,
  ].join("; ");
}

/* UNIT_BOUNDARY_DESCRIPTION: the device features the stream page never gets, whatever a message asks the client to start: the client can ask for a microphone or a camera on the machine's word, and the prompt would name the platform. The clipboard, the keyboard's layout and the screen's wake lock stay, because pasting, typing and watching need them, and the panel's frame hands them on. */
export const STREAM_PAGE_PERMISSIONS = [
  "camera=()",
  "microphone=()",
  "display-capture=()",
  "geolocation=()",
  "usb=()",
  "serial=()",
  "hid=()",
  "midi=()",
].join(", ");

/* UNIT_BOUNDARY_DESCRIPTION: the script the stream page runs before the client. The page shares the content host's origin with artifacts, whose code is an Agent's, so it keeps nothing where that code could read or change it. The client writes its credential into a cookie and its settings into the browser's storage as it loads; the script gives it a cookie jar that keeps nothing and storage of its own, kept in the frame's name. A frame's name lasts across the client's reloads, which is what the client's own guards against endless reloading count on, and belongs to this one frame. */
export const STREAM_FRAME_SCRIPT = `(() => {
  const MARK = "platform-stream:";
  let kept = { l: {}, s: {} };
  try {
    if (window.name.startsWith(MARK)) {
      const read = JSON.parse(window.name.slice(MARK.length));
      if (read && typeof read.l === "object" && typeof read.s === "object") kept = read;
    }
  } catch {}
  const save = () => {
    try { window.name = MARK + JSON.stringify(kept); } catch {}
  };
  const own = (data, k) => Object.prototype.hasOwnProperty.call(data, k);
  const storage = (data) => {
    const methods = {
      key: (i) => Object.keys(data)[i] ?? null,
      getItem: (k) => (own(data, String(k)) ? data[String(k)] : null),
      setItem: (k, v) => { data[String(k)] = String(v); save(); },
      removeItem: (k) => { delete data[String(k)]; save(); },
      clear: () => { for (const k of Object.keys(data)) delete data[k]; save(); },
    };
    return new Proxy(data, {
      get: (_, p) =>
        p === "length" ? Object.keys(data).length
        : own(methods, p) ? methods[p]
        : own(data, p) ? data[p] : undefined,
      set: (_, p, v) => { data[String(p)] = String(v); save(); return true; },
      deleteProperty: (_, p) => { delete data[p]; save(); return true; },
    });
  };
  Object.defineProperty(window, "localStorage", { value: storage(kept.l), configurable: true });
  Object.defineProperty(window, "sessionStorage", { value: storage(kept.s), configurable: true });
  Object.defineProperty(document, "cookie", { get: () => "", set: () => {}, configurable: true });
})();
`;

function withFrameScript(page: string): string {
  const tag = `<script src="./${STREAM_FRAME_SCRIPT_NAME}"></script>`;
  const at = page.indexOf("<script");
  return at === -1 ? page + tag : page.slice(0, at) + tag + page.slice(at);
}

/* UNIT_BOUNDARY_DESCRIPTION: the stream client's page, served on the content host for the browser panel's frame from the released Selkies wheel. Every response carries the page's policy, so a file of the client opened by its address alone is held to it as the page is. The page itself is the wheel's with one tag added, the frame script before the client's own. Nothing is cached: the page's address carries a ticket. */
export function createBrowserStreamApp(opts: {
  contentBaseUrl: string;
  uiBaseUrl: string;
  viewerOrigin: (
    ticket: string | null,
    agentId: string,
  ) => Promise<string | null>;
  root?: string;
}): Hono<{ Variables: { viewerOrigin: string } }> {
  const root = opts.root ?? BROWSER_STREAM_WEB_DIR;
  let page: string | null = null;
  const streamPage = (): string | null => {
    if (page !== null) return page;
    try {
      page = withFrameScript(readFileSync(join(root, "index.html"), "utf-8"));
    } catch {
      return null;
    }
    return page;
  };
  const app = new Hono<{ Variables: { viewerOrigin: string } }>();
  app.use("*", async (c, next) => {
    await next();
    c.res.headers.set(
      "Content-Security-Policy",
      streamPagePolicy({
        contentBaseUrl: opts.contentBaseUrl,
        uiBaseUrl: c.get("viewerOrigin") ?? opts.uiBaseUrl,
      }),
    );
    c.res.headers.set("Cross-Origin-Opener-Policy", "same-origin");
    c.res.headers.set("Permissions-Policy", STREAM_PAGE_PERMISSIONS);
    c.res.headers.set("X-Content-Type-Options", "nosniff");
    c.res.headers.set("Referrer-Policy", "no-referrer");
    c.res.headers.set("X-Robots-Tag", "noindex, nofollow");
    c.res.headers.set("Cache-Control", "no-cache, no-store, must-revalidate");
    c.res.headers.delete("X-Frame-Options");
  });
  app.get(`${BROWSER_STREAM_PATH}:id/${STREAM_FRAME_SCRIPT_NAME}`, (c) =>
    c.body(STREAM_FRAME_SCRIPT, 200, {
      "Content-Type": "text/javascript; charset=utf-8",
    }),
  );
  app.on(
    "GET",
    [`${BROWSER_STREAM_PATH}:id/index.html`, `${BROWSER_STREAM_PATH}:id/`],
    async (c) => {
      const origin = await opts.viewerOrigin(
        c.req.query("token") ?? null,
        c.req.param("id"),
      );
      if (
        origin === null ||
        new URL(origin).origin === new URL(opts.contentBaseUrl).origin
      )
        return c.text("The browser stream ticket is missing or expired.", 401);
      c.set("viewerOrigin", origin);
      const html = streamPage();
      return html === null ? c.text("not found", 404) : c.html(html);
    },
  );
  const assets = serveStatic({
    root,
    rewriteRequestPath: (path) => path.replace(STREAM_PAGE_PREFIX, ""),
  });
  app.get(`${BROWSER_STREAM_PATH}:id/*`, async (c, next) => {
    const path = c.req.path.replace(STREAM_PAGE_PREFIX, "");
    if (
      !/^\/(?:assets\/[\w.-]+\.(?:js|css)|jsdb\/[\w./-]+\.json|manifest\.json|(?:icon(?:-512)?\.png|favicon\.ico|selkies\.svg)|LICENSE|NOTICE)$/.test(
        path,
      )
    )
      return c.text("not found", 404);
    return assets(c, next);
  });
  app.notFound((c) => c.text("not found", 404));
  return app;
}

type Fetchable = { fetch: (req: Request) => Response | Promise<Response> };

/* UNIT_BOUNDARY_DESCRIPTION: what answers on a content host: the stream page under its own directory, and the artifact documents everywhere else, each with its own policy. */
export function contentHostApp(parts: {
  stream: Fetchable;
  artifacts: Fetchable;
}): Fetchable {
  return {
    fetch: (req) =>
      new URL(req.url).pathname.startsWith(BROWSER_STREAM_PATH)
        ? parts.stream.fetch(req)
        : parts.artifacts.fetch(req),
  };
}
