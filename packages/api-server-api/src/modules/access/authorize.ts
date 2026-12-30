import { match } from "ts-pattern";

import { grants, PERMISSIONS, type Permission } from "./permissions.js";
import type { Authenticated, Credential, Principal } from "./principals.js";
import { nameOf, type Resource, type ResourceName } from "./resources.js";
import { ROLES, type Role } from "./roles.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The one decision every request is answered by,
 * through the API, a socket or a file proxy, and the one the web app reads to
 * show a person what they may do. A principal is allowed a permission on a
 * resource when a role it holds there includes the permission and its
 * credential's scopes name it; everything else is denied. It reads no data:
 * the resource arrives with the relationships its roles come from.
 *
 * A denial names the principal, the permission and the resource, and why:
 * - `signedInOnly`: the permission is used only by a person signed in, and
 *   the credential is a key;
 * - `noRole`: the principal holds no role there, which a caller reads as if
 *   the resource did not exist;
 * - `roleLacks`: no role it holds there includes the permission;
 * - `scopeLacks`: a role includes it, but the key's scopes do not name it;
 * - `restricted`: the resource is a Restricted Agent and the permission is
 *   one that opens, which no role holds there, its owner included;
 * - `restrictedSignedInOnly`: the resource is a Restricted Agent, or an
 *   Environment or artifact of one, and the credential is a user's key, or
 *   the permission is one that publishes and the credential is any key. No
 *   key acts on a Restricted Agent but its own and its parent's, and only a
 *   person signed in lets anything leave it.
 *
 * The constraint only takes away, and it is read after the roles, so a
 * caller with no right there is still told so first.
 */
export type DenialReason =
  | "signedInOnly"
  | "noRole"
  | "roleLacks"
  | "scopeLacks"
  | "restricted"
  | "restrictedSignedInOnly";

export interface Denial {
  principal: Principal;
  permission: Permission;
  resource: ResourceName;
  reason: DenialReason;
}

export type Decision =
  { allowed: true; role: Role } | { allowed: false; denial: Denial };

export function authorize(
  caller: Authenticated,
  permission: Permission,
  resource: Resource,
): Decision {
  const { principal, credential } = caller;
  const deny = (reason: DenialReason): Decision => ({
    allowed: false,
    denial: { principal, permission, resource: nameOf(resource), reason },
  });
  if (PERMISSIONS[permission].signedInOnly && credential.kind !== "session")
    return deny("signedInOnly");
  const held = rolesOn(principal, resource);
  if (held.length === 0) return deny("noRole");
  const including = held.filter((role) => grants(ROLES[role], permission));
  if (including.length === 0) return deny("roleLacks");
  if (
    PERMISSIONS[permission].opens &&
    resource.kind === "agent" &&
    resource.restricted
  )
    return deny("restricted");
  if (
    restrictedAgentOf(resource) &&
    (credential.kind === "userKey" ||
      (credential.kind !== "session" && PERMISSIONS[permission].publishes))
  )
    return deny("restrictedSignedInOnly");
  const role = including.find((r) => scopesName(credential, r, permission));
  return role === undefined ? deny("scopeLacks") : { allowed: true, role };
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a resource is a Restricted Agent, or an Environment or artifact under one. */
function restrictedAgentOf(resource: Resource): boolean {
  return match(resource)
    .with({ kind: "agent" }, (agent) => agent.restricted)
    .with({ kind: "environment" }, ({ agent }) => agent.restricted)
    .with(
      { kind: "artifact" },
      ({ holder }) => holder.kind === "agent" && holder.restricted,
    )
    .otherwise(() => false);
}

/* UNIT_BOUNDARY_DESCRIPTION: the roles a principal holds on a resource, from the relationships the resource carries. A role held on an account reaches everything in it; a role held on an Agent covers that Agent, and the Environments and artifacts under it. An Agent holds no role on any account, and roles on Agents only inside its own. The roles it may hold outside its account come from share lists: `viewer` on an Environment or an artifact whose list names it, and `contributor` on an artifact whose list lets it edit, unless the Agent they belong to is a Restricted Agent, whose Apps and artifacts no other Agent opens. Nobody is an editor of an Agent that acts as its owner, whatever its Editor List says, so a write that put a name there anyway gives that person nothing, on its Environments and artifacts neither. */
export function rolesOn(principal: Principal, resource: Resource): Role[] {
  return match(resource)
    .with({ kind: "install" }, () =>
      principal.kind === "user" && principal.operator ? ["admin" as const] : [],
    )
    .with({ kind: "account" }, (account) =>
      principal.kind === "user" && account.owner === principal.id
        ? ["owner" as const]
        : [],
    )
    .with({ kind: "agent" }, (agent) => {
      const roles: Role[] = rolesOn(principal, agent.account);
      if (principal.kind === "user") {
        const email = principal.verifiedEmail;
        if (
          email !== null &&
          !agent.actsAsOwner &&
          agent.editors.includes(email)
        )
          roles.push("editor");
      } else if (agent.account.id === principal.account.id) {
        if (agent.id === principal.id) roles.push("agent");
        if (agent.parent === principal.id) roles.push("parentAgent");
      }
      return roles;
    })
    .with({ kind: "environment" }, (environment) => {
      const roles = rolesOn(principal, environment.agent);
      const { emails, agents } = environment.members;
      if (
        principal.kind === "user"
          ? listsEmail(emails, principal.verifiedEmail)
          : !environment.agent.restricted && agents.includes(principal.id)
      )
        roles.push("viewer");
      return roles;
    })
    .with({ kind: "artifact" }, (artifact) => {
      const roles = rolesOn(principal, artifact.holder);
      if (
        artifact.visibility !== "private" &&
        principal.kind === "user" &&
        listsEmail(artifact.viewers, principal.verifiedEmail)
      )
        roles.push("viewer");
      if (
        artifact.visibility !== "private" &&
        principal.kind === "agent" &&
        !(artifact.holder.kind === "agent" && artifact.holder.restricted)
      ) {
        if (artifact.viewingAgents.includes(principal.id)) roles.push("viewer");
        if (artifact.editingAgents.includes(principal.id))
          roles.push("contributor");
      }
      return roles;
    })
    .exhaustive();
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a list of emails names a person by their verified email; a person with none is on no list. */
function listsEmail(list: readonly string[], email: string | null): boolean {
  return email !== null && list.includes(email);
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a credential's scopes name a permission a role includes. A session narrows nothing. A user's key answers with its one list. An Agent's key answers with its list for that role: `itself` for the roles it holds as itself, `agent`, `viewer` and `contributor`, `subAgents` for `parentAgent`, and nothing for any other role. */
function scopesName(
  credential: Credential,
  role: Role,
  permission: Permission,
): boolean {
  return match(credential)
    .with({ kind: "session" }, () => true)
    .with({ kind: "userKey" }, (key) => grants(key.scopes, permission))
    .with({ kind: "agentKey" }, (key) =>
      role === "agent" || role === "viewer" || role === "contributor"
        ? grants(key.scopes.itself, permission)
        : role === "parentAgent"
          ? grants(key.scopes.subAgents, permission)
          : false,
    )
    .exhaustive();
}
