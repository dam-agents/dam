import type { UserIdentity } from "api-server-api";
import type { ArtifactScope } from "../../../modules/artifact-library/services/artifact-library-service.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: Which artifacts a request's library reaches. An
 * Agent Editor's request runs in the owner's context, bound to the one Shared
 * Agent, so its library holds only what that Agent published: the owner's
 * uploads and the artifacts of the owner's other Agents stay out of reach,
 * whatever id or filter the editor sends. Everyone else keeps their whole
 * library.
 */
export function artifactScopeFor(
  user: Pick<UserIdentity, "actingEditor" | "agentIds">,
): ArtifactScope {
  if (user.actingEditor === undefined) return { kind: "library" };
  const [agentId, ...others] = user.agentIds === "*" ? [] : user.agentIds;
  if (agentId === undefined || others.length > 0)
    throw new Error("an Agent Editor's context is bound to exactly one Agent");
  return { kind: "agent", agentId };
}
