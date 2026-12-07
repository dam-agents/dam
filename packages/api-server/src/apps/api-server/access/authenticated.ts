import {
  accountOfUser,
  PLATFORM_AGENT_KEY_SCOPES,
  type AgentKeyScopes,
  type Authenticated,
} from "api-server-api";
import { err, ok, type Result } from "../../../core/result.js";
import type { ValidatedApiKey } from "../../../modules/api-keys/index.js";
import {
  agentKeyScopesOfStoredScopes,
  permissionsOfStoredScopes,
} from "./stored-scopes.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: Authentication's one answer: which principal a
 * credential proves, and the credential itself. A sign-in proves a user, who
 * is a platform operator when the identity provider says so, and who carries
 * an email only when the provider verified it, since only a verified email
 * may match an Editor List. A key proves the principal it was made for: the
 * key the platform issues to an Agent, and a key a person made for one Agent,
 * prove that Agent, inside its owner's account; every other key proves the
 * person who made it. Nothing here decides what a principal may do.
 */
export function callerOfSignIn(claims: {
  sub: string;
  email?: unknown;
  emailVerified?: unknown;
  operator: boolean;
}): Authenticated {
  const email =
    claims.emailVerified === true && typeof claims.email === "string"
      ? claims.email.trim().toLowerCase()
      : "";
  return {
    principal: {
      kind: "user",
      id: claims.sub,
      verifiedEmail: email === "" ? null : email,
      operator: claims.operator,
    },
    credential: { kind: "session" },
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: a key that names several Agents proves no one principal, and is refused until its owner replaces it. */
export type KeyCallerRefusal = "boundToSeveralAgents";

export function callerOfKey(
  key: ValidatedApiKey,
): Result<Authenticated, KeyCallerRefusal> {
  const account = {
    kind: "account" as const,
    id: accountOfUser(key.ownerSub),
    owner: key.ownerSub,
  };
  const asAgent = (agentId: string, scopes: AgentKeyScopes): Authenticated => ({
    principal: { kind: "agent", id: agentId, account },
    credential: { kind: "agentKey", id: key.id, scopes },
  });
  if (key.agentId !== undefined)
    return ok(asAgent(key.agentId, PLATFORM_AGENT_KEY_SCOPES));
  if (key.agentIds !== "*") {
    const [only, ...more] = key.agentIds;
    if (only === undefined || more.length > 0)
      return err("boundToSeveralAgents");
    return ok(asAgent(only, agentKeyScopesOfStoredScopes(key.scopes)));
  }
  return ok({
    principal: {
      kind: "user",
      id: key.ownerSub,
      verifiedEmail: null,
      operator: false,
    },
    credential: {
      kind: "userKey",
      id: key.id,
      scopes: permissionsOfStoredScopes(key.scopes),
    },
  });
}
