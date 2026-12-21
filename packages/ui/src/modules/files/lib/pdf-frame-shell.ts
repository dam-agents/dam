import runtime from "./pdf-frame-runtime.js?raw";

export const PDF_FRAME_SANDBOX = "allow-scripts";

function attribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/* UNIT_BOUNDARY_DESCRIPTION: the PDF renderer has no network: its document, parser and fixed support assets arrive over a private port. Blob workers inherit this policy. A separate trusted shell holds the renderer under frame-src none, which also prevents the renderer navigating itself to an outside address. Neither frame has the app's origin, forms, popups or top navigation. The nonce belongs only to platform code; PDF bytes never enter this HTML. */
export function pdfFrameShell(nonce: string): string {
  if (!/^[a-zA-Z0-9]+$/.test(nonce)) throw new Error("Invalid PDF frame nonce");
  const policy = [
    "default-src 'none'",
    "connect-src 'none'",
    `script-src 'nonce-${nonce}' blob: 'wasm-unsafe-eval'`,
    "worker-src blob:",
    "img-src data: blob:",
    "font-src data: blob:",
    "style-src 'unsafe-inline'",
    "frame-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
  const head = `<meta http-equiv="Content-Security-Policy" content="${attribute(policy)}"><meta name="referrer" content="no-referrer">`;
  const inner = `${head}<style>html,body{margin:0;background:white}canvas{display:block;max-width:100%;height:auto;margin:auto}</style><script nonce="${nonce}">${runtime.replace(/<\/script/gi, "<\\/script")}</script>`;
  return `<!doctype html>${head}
<style>html,body{margin:0;height:100%;overflow:auto}iframe{display:block;width:100%;height:100%;border:0}</style>
<body><template><iframe title="PDF page" sandbox="${PDF_FRAME_SANDBOX}" srcdoc="${attribute(inner)}"></iframe></template>
<script nonce="${nonce}">
const frame = document.querySelector('template').content.firstElementChild.cloneNode(true);
let connected = false;
window.addEventListener('message', event => {
  if (event.source === frame.contentWindow && event.data?.type === 'pdf-ready') {
    parent.postMessage({type:'pdf-ready'}, '*');
  } else if (!connected && event.source === parent && event.data?.type === 'pdf-connect' && event.ports.length === 1) {
    connected = true;
    frame.contentWindow.postMessage({type:'pdf-connect'}, '*', [event.ports[0]]);
  }
});
document.querySelector('template').replaceWith(frame);
</script>`;
}
