export const SEALED_LIBRARY_HOSTS = [
  "https://cdnjs.cloudflare.com",
  "https://esm.sh",
  "https://cdn.tailwindcss.com",
] as const;

/* UNIT_BOUNDARY_DESCRIPTION: the Content Security Policy of a sealed page. A sealed page loads scripts, styles and fonts only from the platform's three library hosts, takes images and media only from inside the page, and has no way to send data out: no requests, frames or form posts. `self` is true on the content host, where an image artifact's bytes and a public snapshot's page data come from the same host; the app's shell has no origin of its own, so there it is false. */
export function sealPolicy(opts: { self: boolean }): string {
  const hosts = SEALED_LIBRARY_HOSTS.join(" ");
  const self = opts.self ? " 'self'" : "";
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' ${hosts}`,
    `style-src 'unsafe-inline' ${hosts}`,
    `font-src data: ${hosts}`,
    `img-src data: blob:${self}`,
    `media-src data: blob:${self}`,
    `connect-src ${opts.self ? "'self'" : "'none'"}`,
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
}
