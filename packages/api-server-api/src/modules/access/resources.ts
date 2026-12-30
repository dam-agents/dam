import type { ArtifactVisibility } from "../artifact-library/types.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The resources access is decided on, as one tree:
 * the install, an account, an Agent in an account, and a sub-agent, one
 * level below its parent Agent. An Environment sits under the Agent it
 * belongs to, and an artifact under the Agent that made it, or under the
 * account for one of the owner's own. Every other record, such as a
 * schedule, belongs to one Agent or to an account, and is decided on that.
 * Each node carries the stored relationships its roles come from: the user an
 * account belongs to, an Agent's parent, its Editor List, and the share
 * lists of an Environment and of an artifact.
 */

declare const accountIdBrand: unique symbol;

/* UNIT_BOUNDARY_DESCRIPTION: the id of an account. It is its own type, never a user's id, so that an organisation can later hold an account; today an account belongs to one user and `accountOfUser` is the one place that says so. */
export type AccountId = string & { readonly [accountIdBrand]: true };

export function accountOfUser(userId: string): AccountId {
  return userId as AccountId;
}

/* UNIT_BOUNDARY_DESCRIPTION: the user an account belongs to, for the services that still keep data by that user's id; the other half of `accountOfUser`. */
export function ownerOfAccount(account: AccountId): string {
  return account;
}

export interface InstallResource {
  kind: "install";
}

export interface AccountResource {
  kind: "account";
  id: AccountId;
  owner: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: an Agent, with the account above it, its parent when it is a sub-agent, the verified emails on its Editor List, whether it acts as its owner on this install, and whether it is a Restricted Agent. One that acts as its owner holds the platform Connection with the owner's own key: such an Agent is never shared, so its Editor List makes nobody its editor. The restricted mark is the constraint the decision reads from the resource. */
export interface AgentResource {
  kind: "agent";
  id: string;
  account: AccountResource;
  parent: string | null;
  editors: readonly string[];
  actsAsOwner: boolean;
  restricted: boolean;
}

/* UNIT_BOUNDARY_DESCRIPTION: an Environment, under the Agent it belongs to, with who its lists name: the verified emails and the Agent ids on its own list and on its Agent's list for all of its Environments, as one union. */
export interface EnvironmentResource {
  kind: "environment";
  id: string;
  agent: AgentResource;
  members: { emails: readonly string[]; agents: readonly string[] };
}

/* UNIT_BOUNDARY_DESCRIPTION: an artifact, under the Agent that made it, or under the account for one of the owner's own, with its visibility and who it is shared with: the verified emails on its Viewer Allowlist, and the ids of the Agents on its share list, those who may also publish versions named again in `editingAgents`. */
export interface ArtifactResource {
  kind: "artifact";
  id: string;
  holder: AgentResource | AccountResource;
  visibility: ArtifactVisibility;
  viewers: readonly string[];
  viewingAgents: readonly string[];
  editingAgents: readonly string[];
}

export type Resource =
  | InstallResource
  | AccountResource
  | AgentResource
  | EnvironmentResource
  | ArtifactResource;

/* UNIT_BOUNDARY_DESCRIPTION: a resource named without its relationships, as a denial and an audit record name it. */
export type ResourceName =
  | { kind: "install" }
  | { kind: "account" | "agent" | "environment" | "artifact"; id: string };

export function nameOf(resource: Resource): ResourceName {
  return resource.kind === "install"
    ? { kind: "install" }
    : { kind: resource.kind, id: resource.id };
}
