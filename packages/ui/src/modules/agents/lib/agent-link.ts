import { AGENT_ID_RE } from "api-server-api";

export const AGENT_LINK_SCHEME = "platform://agent";
const AGENT_LINK_PREFIX = `${AGENT_LINK_SCHEME}?`;
const SESSION_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const KEYS = new Set(["id", "session"]);

export interface AgentLink {
  agentId: string;
  sessionId: string | null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: an Agent the reply names, as
 * `platform://agent?id=<agent id>[&session=<session id>]`, the line
 * `dam agent create --parent` and `dam run` print. It takes that shape
 * alone: an id of an Agent's shape, at most one session, and no other key,
 * so a link written any other way is no Agent link.
 */
export function parseAgentLink(href: string | undefined): AgentLink | null {
  if (!href?.startsWith(AGENT_LINK_PREFIX)) return null;
  const query = new URLSearchParams(href.slice(AGENT_LINK_PREFIX.length));
  const keys = [...query.keys()];
  if (keys.some((key) => !KEYS.has(key))) return null;
  if (new Set(keys).size !== keys.length) return null;
  const agentId = query.get("id");
  if (agentId === null || !AGENT_ID_RE.test(agentId)) return null;
  const sessionId = query.get("session");
  if (sessionId !== null && !SESSION_ID_RE.test(sessionId)) return null;
  return { agentId, sessionId };
}
