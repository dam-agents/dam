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
