import { openableLink } from "api-server-api/static-page";
import { Hono } from "hono";

import { renderLeaving } from "./renderer.js";

/* UNIT_BOUNDARY_DESCRIPTION: the question before a link of a Restricted Agent's page leaves the organization. A static page runs no script that could ask, so its links point here: the page shows the whole address, with nothing cut off, and opens it only when the person presses the button. It runs no script and loads nothing itself, and never sends the browser on by its own. */
export function createLeavingRoutes(): Hono {
  const routes = new Hono();
  routes.get("/", (c) => {
    const address = openableLink(c.req.query("to") ?? "");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Robots-Tag", "noindex");
    c.header("Cache-Control", "private, no-store");
    c.header(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
    );
    return c.html(renderLeaving(address), address ? 200 : 400);
  });
  return routes;
}
