import type { CleanPage } from "./clean.js";

export const STATIC_FRAME_SANDBOX =
  "allow-popups allow-popups-to-escape-sandbox";

/* UNIT_BOUNDARY_DESCRIPTION: the browser's own rule on a static page, apart from the cleaner: no script runs and nothing loads but the bytes the page carries. `ownImages` lets the platform's image view show the one image it frames from its own host. */
export function staticPolicy(opts: { ownImages?: boolean } = {}): string {
  return [
    "default-src 'none'",
    "script-src 'none'",
    "connect-src 'none'",
    "style-src 'unsafe-inline'",
    `img-src data:${opts.ownImages ? " 'self'" : ""}`,
    "media-src data:",
    "font-src data:",
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
}

function escaped(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* UNIT_BOUNDARY_DESCRIPTION: a cleaned page as a whole document. The platform writes the document, so the policy is its first tag and nothing of the page stands before it. `head` is the platform's own markup, never the page's, and `page.styles` holds the page's stylesheets as the elements the cleaner wrote. */
export function staticDocument(
  page: Omit<CleanPage, "problems">,
  opts: { title: string; head?: string },
): string {
  return `<!doctype html>
${page.rootAttributes}
<head>
<meta http-equiv="Content-Security-Policy" content="${escaped(staticPolicy())}">
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escaped(opts.title)}</title>
${opts.head ?? ""}
${page.styles}
</head>
${page.bodyAttributes}${page.body}</body>
</html>`;
}

/* UNIT_BOUNDARY_DESCRIPTION: the frame the web app puts a static page in: an outer document that holds the page in a frame of its own. A browser lets a frame load a new address by itself when a link in it is followed, and no rule of the page's own document stops that. The outer document's rule does: its frames load nothing by address, so a link the cleaner missed cannot move the page's frame to an outside address. Both frames carry the same sandbox, so links the cleaner wrote still open in a new tab. */
export function staticFrameShell(html: string, title: string): string {
  const policy =
    "default-src 'none'; style-src 'unsafe-inline'; frame-src 'none'";
  return `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="${escaped(policy)}">
<meta name="referrer" content="no-referrer">
<title>${escaped(title)}</title>
<style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style>
<body><iframe title="${escaped(title)}" sandbox="${STATIC_FRAME_SANDBOX}" referrerpolicy="no-referrer" srcdoc="${escaped(html)}"></iframe></body>`;
}
