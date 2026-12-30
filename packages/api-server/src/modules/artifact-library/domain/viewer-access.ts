import {
  accountOfUser,
  authorize,
  callerOfSignIn,
  type AgentResource,
  type ArtifactResource,
  type ArtifactVisibility,
  type Permission,
} from "api-server-api";

import type { ShareSession } from "./share-session.js";

export type ViewDecision = "allow" | "deny";

/* UNIT_BOUNDARY_DESCRIPTION: the one permission the share host asks of a person signed in there, for an artifact only some may open: a restricted one, and the live view of a public interactive page. Its sign-in is asked nothing else, so it opens nothing on the API. */
export const READS_SHARE_LINK = "shareLinks:read" satisfies Permission;

/* UNIT_BOUNDARY_DESCRIPTION: an artifact as the access decision reads it: under the Agent that made it, or under its owner's account when it has no Agent or that Agent is gone, with its visibility, its Viewer Allowlist and the Agents it is shared with. The share host, where only people sign in, passes no Agents. */
export function artifactResource(
  artifact: { id: string; owner: string; visibility: ArtifactVisibility },
  agent: AgentResource | null,
  viewers: readonly string[],
  agents: readonly { agentId: string; canEdit: boolean }[] = [],
): ArtifactResource {
  return {
    kind: "artifact",
    id: artifact.id,
    holder: agent ?? {
      kind: "account",
      id: accountOfUser(artifact.owner),
      owner: artifact.owner,
    },
    visibility: artifact.visibility,
    viewers,
    viewingAgents: agents.map((a) => a.agentId),
    editingAgents: agents.filter((a) => a.canEdit).map((a) => a.agentId),
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Whether a person signed in on the share host
 * may open an artifact there, as the one access decision answers for
 * `shareLinks:read` on it: its owner, and anyone whose verified email is on
 * the Viewer Allowlist of an artifact that is not private. An editor of its
 * Agent, who reads it in the app, is let in here only from the list.
 */
export function decideSharedView(
  artifact: ArtifactResource,
  session: ShareSession,
): ViewDecision {
  const caller = callerOfSignIn({
    sub: session.sub,
    email: session.email,
    emailVerified: session.emailVerified,
    operator: false,
  });
  return authorize(caller, READS_SHARE_LINK, artifact).allowed
    ? "allow"
    : "deny";
}
