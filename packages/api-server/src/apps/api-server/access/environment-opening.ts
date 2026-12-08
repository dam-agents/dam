import {
  authorize,
  type AgentResource,
  type Authenticated,
} from "api-server-api";
import type { GateVisitor } from "../../../modules/environments/domain/gate.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: Whether a person at an Environment's address
 * opens it by their role on its Owning Agent. The one access decision answers
 * it, for `environments:read` on that Agent, so its owner and its editors pass
 * by the same table as every API call, and nobody else does. The person is
 * asked about as signed in, with the email only when their identity provider
 * verified it, since only a verified email may match an Editor List. The
 * gate's own sign-in reaches nothing but the gate; only this one permission is
 * asked of it. An Owning Agent that no longer exists opens to nobody.
 */
export function createRoleOpens(
  agentResource: (agentId: string) => Promise<AgentResource | null>,
): (owningAgentId: string, visitor: GateVisitor) => Promise<boolean> {
  return async (owningAgentId, visitor) => {
    const agent = await agentResource(owningAgentId);
    if (agent === null) return false;
    const person: Authenticated = {
      principal: {
        kind: "user",
        id: visitor.sub,
        verifiedEmail: visitor.email?.trim().toLowerCase() || null,
        operator: false,
      },
      credential: { kind: "session" },
    };
    return authorize(person, "environments:read", agent).allowed;
  };
}
