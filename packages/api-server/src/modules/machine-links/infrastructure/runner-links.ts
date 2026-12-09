import { z } from "zod";
import {
  callRunner,
  type RunnerEndpoint,
} from "../../agents/infrastructure/runner-endpoint.js";
import { linksCapabilityOf } from "../domain/link-ticket.js";

/* UNIT_BOUNDARY_DESCRIPTION: one link the runner holds open between two of its machines: the id of the ticket that opened it, the machine that dialed, the machine it reached, and the id of the API key the ticket was decided with. */
const openLinkSchema = z.object({
  id: z.string(),
  dialer: z.string(),
  target: z.string(),
  key: z.string(),
});
const openLinksSchema = z.object({ links: z.array(openLinkSchema) });
const closedLinksSchema = z.object({ closed: z.number().int().nonnegative() });

export type OpenLink = z.infer<typeof openLinkSchema>;

export function parseOpenLinks(body: unknown): OpenLink[] {
  return openLinksSchema.parse(body).links;
}

/* UNIT_BOUNDARY_DESCRIPTION: the bearer for a runner's link routes, derived from its ticket key. A Secret with no ticket key was written by a controller from before tickets; its runner may still hold links, which nobody can then list or close, so that is an error the caller logs and never an empty list. */
function linksBearer(runner: RunnerEndpoint): string {
  if (!runner.ticketKey)
    throw new Error("the runner's Secret holds no ticket key");
  return linksCapabilityOf(runner.ticketKey);
}

/* UNIT_BOUNDARY_DESCRIPTION: the runner's two link routes, reached with the bearer derived from its ticket key. An error is the caller's to handle: a runner that cannot be reached keeps its links as they are. */
export async function listOpenLinks(
  runner: RunnerEndpoint,
): Promise<OpenLink[]> {
  const body = await callRunner(runner, {
    method: "GET",
    path: "/links",
    bearer: linksBearer(runner),
  });
  return parseOpenLinks(JSON.parse(body));
}

export async function closeLinks(
  runner: RunnerEndpoint,
  ids: readonly string[],
): Promise<number> {
  if (ids.length === 0) return 0;
  const body = await callRunner(runner, {
    method: "POST",
    path: "/links/close",
    bearer: linksBearer(runner),
    body: JSON.stringify({ ids }),
  });
  return closedLinksSchema.parse(JSON.parse(body)).closed;
}
