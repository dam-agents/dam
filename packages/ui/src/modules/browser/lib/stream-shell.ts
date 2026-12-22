export const STREAM_FRAME_LOADED = "platform-browser-stream-loaded";
export const STREAM_FRAME_SANDBOX =
  "allow-scripts allow-same-origin allow-pointer-lock";
const STREAM_FRAME_FEATURES = [
  "autoplay",
  "clipboard-read",
  "clipboard-write",
  "fullscreen",
  "keyboard-map",
  "screen-wake-lock",
];

export function streamFrameAllow(streamBase: string): string {
  const origin = new URL(streamBase).origin;
  return STREAM_FRAME_FEATURES.map(
    (feature) => `${feature} 'self' ${origin}`,
  ).join("; ");
}

const escapeAttribute = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

/* UNIT_BOUNDARY_DESCRIPTION: the trusted shell around the stream client. Its frame policy allows only this Agent's stream directory on the content host. The policy belongs to the parent, so a message that sends the client to another address is refused before the browser contacts it. The shell carries no sign-in and runs only its fixed relay script. It reports child loads so the app can renew the stream ticket, and passes focus to the client. */
export function streamShell(src: string, appOrigin: string): string {
  const url = new URL(src);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.origin === new URL(appOrigin).origin ||
    !/^\/api\/public\/browser-stream\/[a-zA-Z0-9%_-]+\/index\.html$/.test(
      url.pathname,
    )
  ) {
    throw new Error("The browser stream must use its own content origin.");
  }
  const directory = new URL("./", url).href;
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const policy = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
    `frame-src ${directory}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(policy)}">
<style>html,body,iframe{width:100%;height:100%;margin:0;border:0;overflow:hidden}iframe{display:block}</style>
<iframe title="Agent browser stream" sandbox="${STREAM_FRAME_SANDBOX}" allow="${escapeAttribute(streamFrameAllow(url.origin))}"></iframe>
<script nonce="${nonce}">
(() => {
  const frame = document.querySelector("iframe");
  frame.addEventListener("load", () => parent.postMessage("${STREAM_FRAME_LOADED}", "*"));
  window.addEventListener("focus", () => frame.contentWindow.focus());
  frame.src = ${JSON.stringify(url.href).replace(/</g, "\\u003c")};
})();
</script>`;
}
