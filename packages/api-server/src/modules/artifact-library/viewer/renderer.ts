import {
  ARTIFACT_PROMPT_TYPE,
  ARTIFACT_REQUEST_MAX_IN_FLIGHT,
  ARTIFACT_REQUEST_TYPE,
  ARTIFACT_RESPONSE_TYPE,
  ARTIFACT_WHOAMI_TYPE,
  ARTIFACT_DATA_TYPE,
  ARTIFACT_STORAGE_TYPE,
  ARTIFACT_STORAGE_NAME_PREFIX,
  ARTIFACT_BLOCKED_TYPE,
  ARTIFACT_CONVERSATION_TYPE,
  PAGE_STORAGE_MAX_BYTES,
  pageStorageKey,
  artifactIconDataUrl,
  type ArtifactConversationResult,
  type ArtifactKind,
} from "api-server-api";
import { STATIC_FRAME_SANDBOX } from "api-server-api/static-page";
import type { ArtifactApiCaller } from "agent-runtime-api";
import { codeLanguage } from "../domain/artifact-kind.js";
import { MARKDOWN_CSS } from "../infrastructure/markdown-css.js";
import { sealPolicy } from "../domain/page-seal.js";
import {
  ARTIFACT_BRIDGE_SHIM,
  ARTIFACT_SNAPSHOT_BRIDGE_SHIM,
  ARTIFACT_SNAPSHOT_CHECK_SHIM,
  PAGE_STORAGE_FALLBACK,
} from "./bridge-shim.js";
import { ARTIFACT_SIZE_REPORTER, FRAME_PRINT_BODY } from "./print-size.js";
import {
  ARTIFACT_BLOCK_REPORTER,
  ARTIFACT_BLOCK_REPORTER_BODY,
} from "./block-reporter.js";
import { escapeHtml } from "../../../core/escape-html.js";

/* UNIT_BOUNDARY_DESCRIPTION: the frame of a static page on a share page. It may start a download, which the platform's own download page needs; the content host's policy takes that away again from every page an Agent wrote. */
const STATIC_SHARE_FRAME_SANDBOX = `${STATIC_FRAME_SANDBOX} allow-downloads`;

function iconHref(icon: string | null | undefined): string | null {
  return icon ? artifactIconDataUrl(icon) : null;
}

function iconLink(icon: string | null | undefined): string {
  const href = iconHref(icon);
  return href ? `<link rel="icon" href="${escapeHtml(href)}"/>` : "";
}

function jsStringLiteral(s: string): string {
  return JSON.stringify(s).replaceAll("<", "\\u003c");
}

function templateLiteralEscape(s: string): string {
  return s
    .replaceAll("\\", "\\\\")
    .replaceAll("`", "\\`")
    .replaceAll("$", "\\$");
}

const CHROME_CSS = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; margin: 0; }
  body { font-family: system-ui, -apple-system, sans-serif; background: #fafaf9; color: #121619; }
  @media (prefers-color-scheme: dark) { body { background: #0c0a09; color: #fafaf9; } }
  .center-card { min-height: 100dvh; display: flex; align-items: center; justify-content: center; padding: 24px; }
  .card { max-width: 420px; width: 100%; background: light-dark(#fff, #161616); border: 1px solid light-dark(#dde1e6, #393939); border-radius: 12px; padding: 32px; text-align: center; }
  .card h1 { font-size: 20px; margin-bottom: 8px; }
  .card p { font-size: 14px; color: light-dark(#57534e, #a8a29e); margin-bottom: 16px; }
  .card input { width: 100%; height: 40px; padding: 0 12px; border-radius: 6px; border: 1px solid light-dark(#dde1e6, #393939); background: transparent; color: inherit; font-size: 14px; margin-bottom: 12px; }
  .card button, .btn { display: inline-block; height: 40px; line-height: 40px; padding: 0 20px; border-radius: 6px; border: none; background: light-dark(#000, #fff); color: light-dark(#fff, #161616); font-size: 14px; font-weight: 500; cursor: pointer; text-decoration: none; }
  .error { color: #dc2626; font-size: 13px; margin-bottom: 12px; }
`;

const SHARE_ICON_LINK =
  '<link rel="icon" type="image/svg+xml" href="/brand/icon.svg"/><link rel="apple-touch-icon" href="/brand/icon-180.png"/>';

function chromePage(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<meta name="robots" content="noindex, nofollow"/>
${SHARE_ICON_LINK}
<title>${escapeHtml(title)}</title>
<style>${CHROME_CSS}</style>
</head>
<body>${body}</body>
</html>`;
}

export interface WrapperInput {
  title: string;
  iconHref: string | null;
  brandName: string;
  contentUrl: string;
  slug: string;
  version: number;
  downloadName: string;
  sealed: boolean;
  staticPage: boolean;
  relay?: { token: string; caller: ArtifactApiCaller };
  snapshot?: {
    takenAt: Date;
    signInHref: string | null;
    agent: "live" | "disabled" | "deleted";
  };
  liveForSignedIn?: {
    email: string | null;
    publicHref: string;
    signOutNext: string;
  };
}

const FRAME_SANDBOX =
  "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox";
export const RELAYED_FRAME_SANDBOX =
  "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox";

export const VIEWER_PROMPT_NOTICES = {
  sent: "Sent to the agent. It answers on the page, not here.",
  "spend-limit":
    "The agent reached its spend limit for today, so it did not get this.",
  "agent-unreachable": "The agent could not be reached. Try again in a moment.",
  "profile-unavailable":
    "The model this page is set to use cannot run now, so the agent did not get this.",
  "not-allowed": "This page can no longer ask the agent.",
  "invalid-request": "The page sent a prompt the agent cannot take.",
} as const;

const SHARE_LINK_CONVERSATION_REFUSAL = {
  ok: false,
  reason: "share-link",
} as const satisfies ArtifactConversationResult;

function renderViewerRelay(
  slug: string,
  relayToken: string,
  caller: ArtifactApiCaller,
): string {
  const base = `/a/${encodeURIComponent(slug)}`;
  return `<script>
(() => {
  const frame = document.querySelector("iframe");
  const notices = ${JSON.stringify(VIEWER_PROMPT_NOTICES).replaceAll("<", "\\u003c")};
  const caller = ${JSON.stringify(caller).replaceAll("<", "\\u003c")};
  const status = document.getElementById("relay-status");
  let inFlight = 0;
  let hideTimer;
  const show = (text) => {
    status.textContent = text;
    status.hidden = false;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { status.hidden = true; }, 6000);
  };
  const post = (path, body) =>
    fetch(${jsStringLiteral(base)} + path, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "content-type": "application/json",
        authorization: ${jsStringLiteral(`Bearer ${relayToken}`)},
      },
      body: JSON.stringify(body),
    }).then((res) => res.json()).catch(() => ({ ok: false, reason: "agent-unreachable" }));
  window.addEventListener("message", (event) => {
    const page = frame && frame.contentWindow;
    if (!page || event.source !== page) return;
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.type === ${JSON.stringify(ARTIFACT_PROMPT_TYPE)}) {
      void post("/prompt", { prompt: data.prompt, conversation: data.conversation }).then((result) => {
        show(result && result.ok ? notices.sent : notices[result && result.reason] || notices["agent-unreachable"]);
      });
      return;
    }
    if (typeof data.id !== "string") return;
    const reply = (result) => {
      if (frame.contentWindow !== page) return;
      page.postMessage(Object.assign({ type: ${JSON.stringify(ARTIFACT_RESPONSE_TYPE)}, id: data.id }, result), "*");
    };
    if (data.type === ${JSON.stringify(ARTIFACT_WHOAMI_TYPE)}) {
      reply(Object.assign({ ok: true }, caller));
      return;
    }
    if (data.type === ${JSON.stringify(ARTIFACT_CONVERSATION_TYPE)}) {
      reply(${JSON.stringify(SHARE_LINK_CONVERSATION_REFUSAL)});
      return;
    }
    if (data.type === ${JSON.stringify(ARTIFACT_DATA_TYPE)}) {
      void post("/data", { op: data.op, name: data.name, prefix: data.prefix })
        .then((result) => reply(result && typeof result.ok === "boolean" ? result : { ok: false, reason: "unavailable" }));
      return;
    }
    if (data.type !== ${JSON.stringify(ARTIFACT_REQUEST_TYPE)}) return;
    if (inFlight >= ${ARTIFACT_REQUEST_MAX_IN_FLIGHT}) {
      reply({ ok: false, reason: "too-many-requests" });
      return;
    }
    inFlight += 1;
    const { method, path, body, contentType } = data;
    void post("/request", { method, path, body, contentType })
      .then((result) => reply(result && typeof result.ok === "boolean" ? result : { ok: false, reason: "agent-unreachable" }))
      .finally(() => { inFlight -= 1; });
  });
})();
</script>`;
}

function renderSnapshotRelay(slug: string): string {
  const base = `/a/${encodeURIComponent(slug)}`;
  return `<script>
(() => {
  const frame = document.querySelector("iframe");
  window.addEventListener("message", (event) => {
    const page = frame && frame.contentWindow;
    if (!page || event.source !== page) return;
    const data = event.data;
    if (!data || typeof data !== "object" || typeof data.id !== "string") return;
    if (data.type !== ${JSON.stringify(ARTIFACT_DATA_TYPE)}) return;
    void fetch(${jsStringLiteral(base)} + "/snapshot-data", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op: data.op, name: data.name, prefix: data.prefix }),
    })
      .then((res) => res.json())
      .catch(() => ({ ok: false, reason: "unavailable" }))
      .then((result) => {
        if (frame.contentWindow !== page) return;
        page.postMessage(Object.assign({ type: ${JSON.stringify(ARTIFACT_RESPONSE_TYPE)}, id: data.id }, result && typeof result.ok === "boolean" ? result : { ok: false, reason: "unavailable" }), "*");
      });
  });
})();
</script>`;
}

function snapshotStamp(takenAt: Date): string {
  return takenAt.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function renderPageStorage(slug: string): string {
  return `<script>
(() => {
  const key = ${jsStringLiteral(pageStorageKey(slug))};
  let kept = "";
  try { kept = localStorage.getItem(key) || ""; } catch {}
  const placeholder = document.querySelector("iframe");
  const frame = placeholder.cloneNode(false);
  frame.name = ${jsStringLiteral(ARTIFACT_STORAGE_NAME_PREFIX)} + (kept || "{}");
  placeholder.replaceWith(frame);
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== frame.contentWindow || !data || data.type !== ${JSON.stringify(ARTIFACT_STORAGE_TYPE)}) return;
    if (!data.items || typeof data.items !== "object") return;
    const items = {};
    for (const [k, v] of Object.entries(data.items)) if (typeof v === "string") items[k] = v;
    const text = JSON.stringify(items);
    if (text.length > ${PAGE_STORAGE_MAX_BYTES}) return;
    try { localStorage.setItem(key, text); } catch {}
  });
})();
</script>`;
}

export const SHARE_BLOCKED_NOTICE =
  "Some content on this page was blocked because it loads from another site.";

export const SHARE_BLOCKED_NOTICE_BODY = `
(() => {
  const notice = document.getElementById("blocked-notice");
  const show = () => { notice.hidden = false; };
  window.addEventListener("securitypolicyviolation", show, true);
  window.addEventListener("message", (event) => {
    const frame = document.querySelector("iframe");
    if (!frame || !frame.contentWindow || event.source !== frame.contentWindow) return;
    if (event.data && event.data.type === ${JSON.stringify(ARTIFACT_BLOCKED_TYPE)}) show();
  });
})();
`;

const FRAME_FRAGMENT_BODY = `
(() => {
  const frame = document.querySelector("iframe");
  const src = frame.dataset.src;
  frame.src = src + location.hash;
  window.addEventListener("hashchange", () => frame.contentWindow.location.replace(src + location.hash));
})();
`;

export function renderWrapper(input: WrapperInput): string {
  const { slug, version, relay, snapshot, liveForSignedIn } = input;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<meta name="robots" content="noindex, nofollow"/>
${input.iconHref ? `<link rel="icon" href="${escapeHtml(input.iconHref)}"/>` : SHARE_ICON_LINK}
<title>${escapeHtml(input.title)}</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; margin: 0; }
  html, body { height: 100%; }
  body { display: flex; flex-direction: column; font-family: system-ui, -apple-system, sans-serif; background: light-dark(#fafaf9, #0c0a09); }
  .banner { display: flex; align-items: center; gap: 12px; height: 40px; padding: 0 12px; font-size: 12px; color: light-dark(#57534e, #a8a29e); border-bottom: 1px solid light-dark(#dde1e6, #393939); background: light-dark(#fff, #161616); }
  .banner .title { font-weight: 600; color: light-dark(#121619, #fafaf9); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .banner .spacer { flex: 1; }
  .banner a { color: inherit; text-decoration: none; border: 1px solid light-dark(#dde1e6, #393939); border-radius: 6px; padding: 3px 10px; }
  .banner a:hover { background: light-dark(#f2f4f8, #262626); }
  iframe { flex: 1; width: 100%; border: 0; background: #fff; }
  .banner .snapshot { font-weight: 600; color: light-dark(#8a3c00, #ffb784); }
  .banner .blocked { font-weight: 600; color: light-dark(#8a3c00, #ffb784); }
  .banner .live { font-weight: 600; color: light-dark(#0e6027, #6fdc8c); }
  .banner .signout { margin: 0; }
  .banner .signout button { font: inherit; color: inherit; background: none; cursor: pointer; border: 1px solid light-dark(#dde1e6, #393939); border-radius: 6px; padding: 3px 10px; }
  @media (max-width: 720px) {
    .banner { height: auto; min-height: 40px; flex-wrap: wrap; row-gap: 4px; padding: 6px 12px; }
    .banner .brandline { display: none; }
    .banner .spacer { display: none; }
  }
  .relay-status { position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); max-width: calc(100% - 32px); padding: 8px 14px; border-radius: 6px; background: #161616; color: #fafaf9; font: 13px/1.4 system-ui, sans-serif; box-shadow: 0 2px 8px rgba(0,0,0,.3); }
  @media print {
    html, body { height: auto; }
    body { display: block; background: none; }
    .banner, .relay-status { display: none; }
  }
</style>
</head>
<body>
<div class="banner">
  <span class="title">${escapeHtml(input.title)}</span>
  ${snapshot ? `<span class="snapshot" title="The page as it was at that time. It is not connected to its agent, so nothing on it reaches the agent.">Snapshot · as of <time datetime="${snapshot.takenAt.toISOString()}">${escapeHtml(snapshotStamp(snapshot.takenAt))}</time> · not live${snapshot.agent === "live" ? "" : ` · its agent is ${snapshot.agent}`}</span>` : ""}
  ${input.sealed ? `<span id="blocked-notice" class="blocked" role="status" hidden>${SHARE_BLOCKED_NOTICE}</span>` : ""}
  <span class="brandline">user-generated content · shared via ${escapeHtml(input.brandName)}</span>
  <span class="spacer"></span>
  ${snapshot?.signInHref ? `<a href="${escapeHtml(snapshot.signInHref)}">Invited? Sign in for the live page</a>` : ""}
  ${liveForSignedIn ? `<span class="live">Live page${liveForSignedIn.email ? ` · signed in as ${escapeHtml(liveForSignedIn.email)}` : ""} · anyone else with the link sees a snapshot</span><a href="${escapeHtml(liveForSignedIn.publicHref)}">View as the public</a><form class="signout" method="post" action="/auth/logout"><input type="hidden" name="next" value="${escapeHtml(liveForSignedIn.signOutNext)}"><button type="submit">Sign out</button></form>` : ""}
  ${snapshot ? "" : `<a href="/a/${escapeHtml(slug)}/raw?v=${version}&download=1" download="${escapeHtml(input.downloadName)}">Source</a>`}
</div>
<iframe sandbox="${input.staticPage ? STATIC_SHARE_FRAME_SANDBOX : relay ? RELAYED_FRAME_SANDBOX : FRAME_SANDBOX}" data-src="${escapeHtml(input.contentUrl)}" title="${escapeHtml(input.title)}"></iframe>
${renderPageStorage(slug)}
<script>${FRAME_FRAGMENT_BODY}</script>
<script>${FRAME_PRINT_BODY}</script>
${relay ? `<div id="relay-status" class="relay-status" role="status" hidden></div>\n${renderViewerRelay(slug, relay.token, relay.caller)}` : ""}
${snapshot ? renderSnapshotRelay(slug) : ""}
${input.sealed ? `<script>${SHARE_BLOCKED_NOTICE_BODY}</script>` : ""}
</body>
</html>`;
}

export type ArtifactBridge = "owner" | "snapshot" | "snapshot-check";

const BRIDGE_SHIMS: Record<ArtifactBridge, string> = {
  owner: ARTIFACT_BRIDGE_SHIM,
  snapshot: ARTIFACT_SNAPSHOT_BRIDGE_SHIM,
  "snapshot-check": ARTIFACT_SNAPSHOT_CHECK_SHIM,
};

function blockReporter(sealed: boolean): string {
  return sealed ? ARTIFACT_BLOCK_REPORTER : "";
}

const OWN_ICON = /<link\b[^>]*\brel\s*=\s*["']?[^"'>]*\bicon\b/i;

export function renderHtmlInner(
  content: string,
  bridge?: ArtifactBridge,
  icon?: string | null,
  snapshotPieces?: Record<string, string>,
  sealed = false,
): string {
  const pieces = snapshotPieces
    ? `<script>window.__platformSnapshotPieces = ${JSON.stringify(snapshotPieces).replaceAll("<", "\\u003c")};</script>`
    : "";
  const shim = bridge
    ? `${PAGE_STORAGE_FALLBACK}${pieces}${BRIDGE_SHIMS[bridge]}`
    : "";
  const base = /<base[\s>]/i.test(content) ? "" : `<base target="_blank">`;
  const favicon = OWN_ICON.test(content) ? "" : iconLink(icon);
  const prelude = `${blockReporter(sealed)}${ARTIFACT_SIZE_REPORTER}${shim}${base}${favicon}`;
  const headMatch = content.match(/<head[^>]*>/i);
  if (headMatch && headMatch.index !== undefined) {
    const at = headMatch.index + headMatch[0].length;
    return `${content.slice(0, at)}${prelude}${content.slice(at)}`;
  }
  return `${prelude}${content}`;
}

const JSX_IMPORT_MAP = `{
  "imports": {
    "react": "https://esm.sh/react@18.3.1",
    "react-dom": "https://esm.sh/react-dom@18.3.1",
    "react-dom/client": "https://esm.sh/react-dom@18.3.1/client",
    "react/jsx-runtime": "https://esm.sh/react@18.3.1/jsx-runtime",
    "recharts": "https://esm.sh/recharts@2.12.7?bundle-deps&external=react,react-dom",
    "lucide-react": "https://esm.sh/lucide-react@0.383.0?bundle-deps&external=react,react-dom",
    "d3": "https://esm.sh/d3@7.9.0?bundle-deps",
    "three": "https://esm.sh/three@0.128.0?bundle-deps",
    "lodash": "https://esm.sh/lodash-es@4.17.21",
    "mathjs": "https://esm.sh/mathjs@13.2.3?bundle-deps",
    "papaparse": "https://esm.sh/papaparse@5.4.1?bundle-deps",
    "chart.js": "https://esm.sh/chart.js@4.4.7?bundle-deps",
    "tone": "https://esm.sh/tone@15.0.4?bundle-deps",
    "plotly": "https://esm.sh/plotly.js-dist-min@2.35.2?bundle-deps"
  }
}`;

function renderJsxInner(
  source: string,
  title: string,
  icon: string | null | undefined,
  sealed: boolean,
): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escapeHtml(title)}</title>
${iconLink(icon)}
${blockReporter(sealed)}${ARTIFACT_SIZE_REPORTER}
<script type="importmap">${JSX_IMPORT_MAP}</script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/babel-standalone/7.26.4/babel.min.js" integrity="sha384-x/ilTFv/u/eu6YSmkFDZl5V5Mm/pkxxcVv2cVJOrr1J0rvILhMvRBCy6yA75wYBj" crossorigin="anonymous"></script>
<script src="https://cdn.tailwindcss.com/3.4.16"></script>
<style>#error-display { font: 13px/1.5 ui-monospace, monospace; color: #dc2626; white-space: pre-wrap; padding: 16px; }</style>
</head>
<body>
<div id="root"></div>
<div id="error-display"></div>
<script type="module">
const SOURCE = \`${templateLiteralEscape(source)}\`;
const errorBox = document.getElementById("error-display");
try {
  const [React, ReactDOMClient] = await Promise.all([
    import("react"),
    import("react-dom/client"),
  ]);
  window.React = React.default ?? React;

  // Resolve every static import through the import map before executing.
  const specifiers = new Set();
  const importRe = /import\\s+(?:[\\w*{},\\s]+\\s+from\\s+)?["']([^"']+)["']/g;
  for (let m; (m = importRe.exec(SOURCE)); ) specifiers.add(m[1]);
  const moduleCache = {};
  for (const spec of specifiers) {
    moduleCache[spec] = await import(spec);
  }
  moduleCache["react"] = React;
  moduleCache["react-dom/client"] = ReactDOMClient;

  const transformed = Babel.transform(SOURCE, {
    presets: [["react", { runtime: "classic" }]],
    plugins: ["transform-modules-commonjs"],
    filename: "artifact.jsx",
  }).code;

  const module = { exports: {} };
  const require = (spec) => {
    const mod = moduleCache[spec];
    if (!mod) throw new Error("Unresolved import: " + spec);
    return mod;
  };
  new Function("exports", "require", "module", "React", transformed)(
    module.exports, require, module, window.React,
  );
  const Component = module.exports.default ?? module.exports;
  if (typeof Component !== "function") {
    throw new Error("Artifact does not export a React component as its default export.");
  }
  ReactDOMClient.createRoot(document.getElementById("root")).render(
    window.React.createElement(Component),
  );
} catch (err) {
  errorBox.textContent = String(err && err.stack ? err.stack : err);
}
</script>
</body>
</html>`;
}

function renderMarkdownInner(
  source: string,
  title: string,
  icon: string | null | undefined,
  sealed: boolean,
): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escapeHtml(title)}</title>
${iconLink(icon)}
${blockReporter(sealed)}${ARTIFACT_SIZE_REPORTER}
<script src="https://cdnjs.cloudflare.com/ajax/libs/marked/12.0.2/marked.min.js" integrity="sha384-/TQbtLCAerC3jgaim+N78RZSDYV7ryeoBCVqTuzRrFec2akfBkHS7ACQ3PQhvMVi" crossorigin="anonymous"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/dompurify/3.1.6/purify.min.js" integrity="sha384-+VfUPEb0PdtChMwmBcBmykRMDd+v6D/oFmB3rZM/puCMDYcIvF968OimRh4KQY9a" crossorigin="anonymous"></script>
<style>${MARKDOWN_CSS}</style>
</head>
<body>
<main id="content"></main>
<script>
const SOURCE = ${jsStringLiteral(source)};
const html = DOMPurify.sanitize(marked.parse(SOURCE));
document.getElementById("content").innerHTML = html;
for (const a of document.querySelectorAll("a[href]")) a.target = "_blank";
</script>
</body>
</html>`;
}

function renderCodeInner(
  source: string,
  fileName: string,
  title: string,
  icon: string | null | undefined,
  sealed: boolean,
): string {
  const lang = codeLanguage(fileName);
  const langClass = lang ? ` class="language-${escapeHtml(lang)}"` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escapeHtml(title)}</title>
${iconLink(icon)}
${blockReporter(sealed)}${ARTIFACT_SIZE_REPORTER}
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github.min.css" integrity="sha384-eFTL69TLRZTkNfYZOLM+G04821K1qZao/4QLJbet1pP4tcF+fdXq/9CdqAbWRl/L" crossorigin="anonymous" media="(prefers-color-scheme: light)"/>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github-dark.min.css" integrity="sha384-wH75j6z1lH97ZOpMOInqhgKzFkAInZPPSPlZpYKYTOqsaizPvhQZmAtLcPKXpLyH" crossorigin="anonymous" media="(prefers-color-scheme: dark)"/>
<script src="https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/highlight.min.js" integrity="sha384-F/bZzf7p3Joyp5psL90p/p89AZJsndkSoGwRpXcZhleCWhd8SnRuoYo4d0yirjJp" crossorigin="anonymous"></script>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; background: light-dark(#fff, #0d1117); }
  pre { margin: 0; padding: 20px; font: 12.5px/1.65 ui-monospace, monospace; overflow-x: auto; }
</style>
</head>
<body>
<pre><code${langClass}>${escapeHtml(source)}</code></pre>
<script>hljs.highlightAll();</script>
</body>
</html>`;
}

export function renderTextKindInner(
  kind: Exclude<ArtifactKind, "binary">,
  source: string,
  opts: {
    title: string;
    icon?: string | null;
    fileName: string;
    bridge?: ArtifactBridge;
    snapshotPieces?: Record<string, string>;
    sealed: boolean;
  },
): string {
  if (kind === "html")
    return renderHtmlInner(
      source,
      opts.bridge,
      opts.icon,
      opts.snapshotPieces,
      opts.sealed,
    );
  if (kind === "jsx")
    return renderJsxInner(source, opts.title, opts.icon, opts.sealed);
  if (kind === "markdown")
    return renderMarkdownInner(source, opts.title, opts.icon, opts.sealed);
  return renderCodeInner(
    source,
    opts.fileName,
    opts.title,
    opts.icon,
    opts.sealed,
  );
}

export const SEALED_FRAME_SANDBOX =
  "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox";

export const SEALED_SHELL_RELAY_BODY = `
(() => {
  const held = document.querySelector("template");
  const frame = document.importNode(held.content.firstElementChild, true);
  frame.name = window.name;
  held.replaceWith(frame);
  window.addEventListener("message", (event) => {
    const page = frame.contentWindow;
    if (!page) return;
    if (event.source === page) window.parent.postMessage(event.data, "*");
    else if (event.source === window.parent) page.postMessage(event.data, "*");
  });
})();
`;

/* UNIT_BOUNDARY_DESCRIPTION: the shell of a sealed page in the app. The app shows an artifact as a `srcdoc` frame, which has no response to carry a policy header, so the shell carries the seal policy as its first tag and holds the artifact in an inner `srcdoc` frame that inherits it. The policy on the shell, outside the artifact, is what stops the artifact from sending itself to another address. The inner frame is held in a template until the shell's script gives it the shell's own frame name, which carries the page's kept browser storage. The script then passes every message between the app and the artifact, so the app keeps talking to one frame. The shell runs the block reporter too, because a blocked attempt of the artifact to leave fires in the shell, not in the artifact. */
export function renderSealedShell(inner: string): string {
  return `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="${escapeHtml(sealPolicy({ self: false }))}">
<style>:root { color-scheme: light dark; } html, body { margin: 0; height: 100%; overflow: hidden; } iframe { display: block; width: 100%; height: 100%; border: 0; }</style>
<body>
<script>${ARTIFACT_BLOCK_REPORTER_BODY}</script>
<template><iframe sandbox="${SEALED_FRAME_SANDBOX}" srcdoc="${escapeHtml(inner)}"></iframe></template>
<script>${SEALED_SHELL_RELAY_BODY}</script>
`;
}

export function renderImageInner(
  rawUrl: string,
  title: string,
  staticPage = false,
): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>${escapeHtml(title)}</title>
<style>:root{color-scheme:light dark;} body { margin: 0; min-height: 100dvh; display: flex; align-items: center; justify-content: center; background: light-dark(#fafaf9, #0c0a09); } img { max-width: 100%; max-height: 100dvh; }</style>
${staticPage ? "" : ARTIFACT_SIZE_REPORTER}
</head>
<body><img src="${escapeHtml(rawUrl)}" alt="${escapeHtml(title)}"/></body>
</html>`;
}

export function renderDownloadInner(input: {
  title: string;
  fileName: string;
  sizeBytes: number;
  rawUrl: string;
}): string {
  const size =
    input.sizeBytes >= 1024 * 1024
      ? `${(input.sizeBytes / (1024 * 1024)).toFixed(1)} MB`
      : `${Math.max(1, Math.round(input.sizeBytes / 1024))} KB`;
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>${escapeHtml(input.title)}</title>
<style>${CHROME_CSS}</style>
${ARTIFACT_SIZE_REPORTER}
</head>
<body>
<div class="center-card"><div class="card">
  <h1>${escapeHtml(input.title)}</h1>
  <p>${escapeHtml(input.fileName)} · ${size}</p>
  <a class="btn" href="${escapeHtml(input.rawUrl)}" download="${escapeHtml(input.fileName)}">Download</a>
</div></div>
</body>
</html>`;
}

export function renderLeaving(address: URL | null): string {
  if (!address)
    return chromePage(
      "Link not opened",
      `<div class="center-card"><div class="card"><h1>This link opens nothing</h1><p>It names no web page. Close this tab to go back.</p></div></div>`,
    );
  const to = address.host
    ? `, to <strong>${escapeHtml(address.host)}</strong>`
    : "";
  return chromePage(
    "Open this link?",
    `<div class="center-card"><div class="card" style="max-width:560px;text-align:left">
  <h1>Open this link?</h1>
  <p>An agent wrote this link. It goes outside your organization${to}. An address can carry data, so read all of it before you open it.</p>
  <p style="max-height:50dvh;overflow:auto;padding:8px 10px;border:1px solid light-dark(#dde1e6, #393939);border-radius:6px;font-family:ui-monospace,monospace;font-size:12px;line-height:1.5;overflow-wrap:anywhere;color:inherit">${escapeHtml(address.href)}</p>
  <a class="btn" href="${escapeHtml(address.href)}" rel="noopener noreferrer">Open link</a>
  <p style="margin:12px 0 0">To stay, close this tab.</p>
</div></div>`,
  );
}

export function renderExpired(input: { withinGrace: boolean }): string {
  const { heading, detail } = input.withinGrace
    ? {
        heading: "This artifact is scheduled for deletion",
        detail:
          "Its retention date has passed. The owner can still restore it from their artifact library for a short time.",
      }
    : {
        heading: "This artifact has been deleted",
        detail:
          "Its retention date passed and its content is no longer available.",
      };
  return chromePage(
    `410 — ${input.withinGrace ? "scheduled for deletion" : "deleted"}`,
    `<div class="center-card"><div class="card">
      <h1>${heading}</h1>
      <p>${detail}</p>
    </div></div>`,
  );
}

export function renderNotFound(): string {
  return chromePage(
    "404 — not found",
    `<div class="center-card"><div class="card">
      <h1>Nothing here</h1>
      <p>This link doesn't exist, was made private, or has been deleted.</p>
    </div></div>`,
  );
}

export interface FolderPageArtifact {
  slug: string;
  title: string;
  kind: ArtifactKind;
  version: number;
  viewCount: number;
  createdAt: Date;
  expiresAt: Date | null;
}

export function renderFolderPage(input: {
  name: string;
  brandName: string;
  artifacts: FolderPageArtifact[];
}): string {
  const rows = input.artifacts
    .map((a) => {
      const expired =
        a.expiresAt !== null && a.expiresAt.getTime() < Date.now();
      return `<a class="row${expired ? " expired" : ""}" href="/a/${escapeHtml(a.slug)}">
        <span class="kind">${escapeHtml(a.kind.toUpperCase())}</span>
        <span class="rtitle">${escapeHtml(a.title)}</span>
        <span class="meta">${a.version > 1 ? `v${a.version} · ` : ""}${a.viewCount} views${expired ? " · unavailable" : ""}</span>
      </a>`;
    })
    .join("\n");
  return chromePage(
    input.name,
    `<style>
      .folder { max-width: 720px; margin: 0 auto; padding: 40px 20px; }
      .folder h1 { font-size: 24px; margin-bottom: 4px; }
      .folder .sub { font-size: 13px; color: light-dark(#57534e, #a8a29e); margin-bottom: 24px; }
      .row { display: flex; align-items: center; gap: 12px; padding: 12px 14px; border: 1px solid light-dark(#dde1e6, #393939); border-radius: 8px; margin-bottom: 8px; text-decoration: none; color: inherit; background: light-dark(#fff, #161616); }
      .row:hover { background: light-dark(#f2f4f8, #262626); }
      .row.expired { opacity: 0.5; }
      .kind { font-size: 10px; font-weight: 700; letter-spacing: 0.5px; border-radius: 999px; padding: 2px 8px; background: light-dark(#edf5ff, #0f1f3a); color: light-dark(#0f62fe, #4589ff); }
      .rtitle { font-size: 14px; font-weight: 500; flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .meta { font-size: 12px; color: light-dark(#57534e, #a8a29e); white-space: nowrap; }
    </style>
    <div class="folder">
      <h1>${escapeHtml(input.name)}</h1>
      <p class="sub">${input.artifacts.length} shared artifact${input.artifacts.length === 1 ? "" : "s"} · via ${escapeHtml(input.brandName)}</p>
      ${rows}
    </div>`,
  );
}

export function renderSignInRedirect(loginUrl: string): string {
  return chromePage(
    "Signing in",
    `<script>location.replace(${jsStringLiteral(loginUrl)} + encodeURIComponent(location.hash));</script>`,
  );
}

export function renderSignInFailed(input: {
  brandName: string;
  retryUrl: string;
}): string {
  return chromePage(
    "Sign-in didn't work",
    `<div class="center-card"><div class="card">
      <h1>Sign-in didn't work</h1>
      <p>The sign-in link expired or was already used. Try again to open the shared page via ${escapeHtml(input.brandName)}.</p>
      <a class="btn" href="${escapeHtml(input.retryUrl)}">Try again</a>
    </div></div>`,
  );
}

export function renderNoAccess(input: {
  email: string | null;
  emailVerified?: boolean;
  brandName: string;
  next: string;
}): string {
  const detail =
    input.email === null
      ? "Your account has no email address on record, so it cannot be on a viewer list."
      : input.emailVerified === false
        ? `You are signed in as <strong>${escapeHtml(input.email)}</strong>, but that email address is not verified, so it does not count for a viewer list. Verify it, then sign in again.`
        : `You are signed in as <strong>${escapeHtml(input.email)}</strong>. Ask the person who sent you this link to add you, or sign in with another account.`;
  return chromePage(
    `You don't have access · ${input.brandName}`,
    `<div class="center-card"><div class="card">
      <h1>You don't have access.</h1>
      <p>${detail}</p>
      <form method="post" action="/auth/logout">
        <input type="hidden" name="next" value="${escapeHtml(input.next)}">
        <button type="submit">Switch account</button>
      </form>
    </div></div>`,
  );
}
