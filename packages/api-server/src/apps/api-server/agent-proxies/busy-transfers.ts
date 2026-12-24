import type { Context } from "hono";
import type { ApiVariables } from "../deps.js";

// UNIT_BOUNDARY_DESCRIPTION: the answer to a file transfer that got no lease of the transfer budget in time: nothing of it was sent, and the client may ask again.
export function busyTransfers(
  c: Context<{ Variables: ApiVariables }>,
): Response {
  return c.json(
    {
      error: "transfers-busy",
      message: "Too many file transfers are running. Try again in a moment.",
    },
    503,
    { "Retry-After": "10" },
  );
}
