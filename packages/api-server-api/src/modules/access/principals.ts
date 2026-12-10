import type { Permission } from "./permissions.js";
import type { AccountResource } from "./resources.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: Who asks, and what proves it. A principal is a
 * user or an Agent; an Agent is a principal of its own, like a service
 * account, inside its owner's account. A credential proves a principal: a
 * signed-in session or a user's API key for a user, an Agent's API key for
 * an Agent. Only a sign-in carries a verified email, so only a person signed
 * in can match an Agent's Editor List.
 */
export interface UserPrincipal {
  kind: "user";
  id: string;
  verifiedEmail: string | null;
  operator: boolean;
}

/* UNIT_BOUNDARY_DESCRIPTION: an Agent as a principal, with the account it is in and the user that account belongs to. */
export interface AgentPrincipal {
  kind: "agent";
  id: string;
  account: AccountResource;
}

export type Principal = UserPrincipal | AgentPrincipal;

/* UNIT_BOUNDARY_DESCRIPTION: the user who answers for a principal: a user for themselves, an Agent's owner for the Agent. The terms a call is admitted by are this user's. */
export function accountableUser(principal: Principal): string {
  return principal.kind === "user" ? principal.id : principal.account.owner;
}

export interface SessionCredential {
  kind: "session";
}

/* UNIT_BOUNDARY_DESCRIPTION: a user's API key: one list of scopes over everything that user's roles reach. */
export interface UserKeyCredential {
  kind: "userKey";
  id: string;
  scopes: readonly Permission[];
}

/* UNIT_BOUNDARY_DESCRIPTION: what an Agent's API key allows: one list on its own Agent and one on that Agent's sub-agents. The roles `agent` and `parentAgent` are their ceiling; the lists are the switches an owner turns per Agent. */
export interface AgentKeyScopes {
  itself: readonly Permission[];
  subAgents: readonly Permission[];
}

export interface AgentKeyCredential {
  kind: "agentKey";
  id: string;
  scopes: AgentKeyScopes;
}

export type Credential =
  SessionCredential | UserKeyCredential | AgentKeyCredential;

/* UNIT_BOUNDARY_DESCRIPTION: a principal together with the credential that proved it. Only these pairs exist: a user proves itself with a session or a user's key, an Agent with an Agent's key. */
export type Authenticated =
  | {
      principal: UserPrincipal;
      credential: SessionCredential | UserKeyCredential;
    }
  | { principal: AgentPrincipal; credential: AgentKeyCredential };

/**
 * UNIT_BOUNDARY_DESCRIPTION: The email of a person signed in, the one an
 * Editor List is matched by and a person is shown by. Only a sign-in carries
 * one, and authentication keeps it only when the identity provider verified
 * it, so an API key is never an Agent Editor, and an unverified email, which
 * could name anyone, never counts.
 */
export function signedInEmailOf(caller: Authenticated): string | null {
  return caller.principal.kind === "user" &&
    caller.credential.kind === "session"
    ? caller.principal.verifiedEmail
    : null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The user a sign-in proves, with its session as
 * the credential: a platform operator when the identity provider says so,
 * and an email only when the provider verified it, trimmed and lowercased,
 * since only a verified email may match an Editor List or a share list. The
 * API's sign-in, the Environment gate's and the share host's all prove a
 * person through this one function.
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
