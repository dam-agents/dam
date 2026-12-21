import { insideHostFor } from "api-server-api";

export type OutsideContent = "allowed" | "held";

interface MarkedAgent {
  id: string;
  restricted: boolean;
}

interface KnownAgents {
  list: readonly MarkedAgent[];
  shared: readonly MarkedAgent[];
}

/* UNIT_BOUNDARY_DESCRIPTION: whether what an Agent wrote may make the viewer's browser contact a server outside the platform. The viewer's browser loads a reply, a chat form and a file preview, so no network rule of the Agent sees what they load. Only an Agent that is known and carries no restricted mark is allowed: a Restricted Agent is held, and so is an Agent whose mark is not known yet, because the Agents are still loading or the Agent is not among them. The mark never changes, so an Agent once allowed stays allowed. Nothing else is read: no feature and no setting of the owner or the viewer decides. */
export function outsideContentOf(
  agents: KnownAgents | undefined,
  agentId: string | null,
): OutsideContent {
  if (!agents || agentId === null) return "held";
  const agent =
    agents.list.find((a) => a.id === agentId) ??
    agents.shared.find((a) => a.id === agentId);
  return agent?.restricted === false ? "allowed" : "held";
}

function resolved(address: string, appOrigin: string): URL | null {
  try {
    return new URL(address, appOrigin);
  } catch {
    return null;
  }
}

/* UNIT_BOUNDARY_DESCRIPTION: whether the browser may load an image or a media file at this address by itself, as the content shows. Held content loads only what the page already carries, a `data:` or `blob:` address, or what the platform's own origin serves. An address is resolved before it is judged, so `//host/path`, which names another site without a scheme, is outside. */
export function loadsBySelf(
  outside: OutsideContent,
  address: string,
  appOrigin: string,
): boolean {
  if (outside === "allowed") return true;
  const url = resolved(address, appOrigin);
  if (!url) return false;
  if (url.protocol === "data:" || url.protocol === "blob:") return true;
  return url.origin === appOrigin;
}

/* UNIT_BOUNDARY_DESCRIPTION: whether following a link in held content asks the person first. A link to the platform itself, or to a host the install lists as inside the organization, opens at once. Every other address asks: a site outside, an address that is no web address at all, such as `mailto:`, which can carry data as well, and any address while the list of inside hosts is not known. */
export function asksBeforeOpening(
  outside: OutsideContent,
  address: string,
  appOrigin: string,
  insideHosts: readonly string[] | undefined,
): boolean {
  if (outside === "allowed") return false;
  const url = resolved(address, appOrigin);
  if (!url) return true;
  if (url.protocol !== "https:" && url.protocol !== "http:") return true;
  if (url.origin === appOrigin) return false;
  if (!insideHosts) return true;
  return insideHostFor(insideHosts, url.hostname) === null;
}
