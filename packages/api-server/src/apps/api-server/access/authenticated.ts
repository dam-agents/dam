import { accountOfUser, type Authenticated } from "api-server-api";
import type { ValidatedApiKey } from "../../../modules/api-keys/index.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: Authentication's one answer: which principal a
 * credential proves, and the credential itself. A sign-in proves a user, who
 * is a platform operator when the identity provider says so, and who carries
 * an email only when the provider verified it, since only a verified email
 * may match an Editor List. A key proves the principal it was made for: a key
 * that names an Agent proves that Agent, inside its owner's account; every
 * other key proves the person who made it. Nothing here decides what a
 * principal may do.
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

export function callerOfKey(key: ValidatedApiKey): Authenticated {
  const { holder } = key;
  if (holder.kind === "agent")
    return {
      principal: {
        kind: "agent",
        id: holder.agentId,
        account: {
          kind: "account",
          id: accountOfUser(key.ownerSub),
          owner: key.ownerSub,
        },
      },
      credential: { kind: "agentKey", id: key.id, scopes: holder.scopes },
    };
  return {
    principal: {
      kind: "user",
      id: key.ownerSub,
      verifiedEmail: null,
      operator: false,
    },
    credential: { kind: "userKey", id: key.id, scopes: holder.scopes },
  };
}
