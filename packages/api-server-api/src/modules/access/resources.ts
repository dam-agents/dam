/**
 * UNIT_BOUNDARY_DESCRIPTION: The resources access is decided on, as one tree:
 * the install, an account, an Agent in an account, and a sub-agent, one
 * level below its parent Agent. Every other record, such as a schedule or an
 * artifact, belongs to one Agent or to an account, and is decided on that.
 * Each node carries the stored relationships its roles come from: the user an
 * account belongs to, an Agent's parent, and its Editor List.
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

/* UNIT_BOUNDARY_DESCRIPTION: an Agent, with the account above it, its parent when it is a sub-agent, the verified emails on its Editor List, and whether it acts as its owner on this install: it holds the platform Connection with the owner's own key. Such an Agent is never shared, so its Editor List makes nobody its editor. */
export interface AgentResource {
  kind: "agent";
  id: string;
  account: AccountResource;
  parent: string | null;
  editors: readonly string[];
  actsAsOwner: boolean;
}

export type Resource = InstallResource | AccountResource | AgentResource;

/* UNIT_BOUNDARY_DESCRIPTION: a resource named without its relationships, as a denial and an audit record name it. */
export type ResourceName =
  { kind: "install" } | { kind: "account" | "agent"; id: string };

export function nameOf(resource: Resource): ResourceName {
  return resource.kind === "install"
    ? { kind: "install" }
    : { kind: resource.kind, id: resource.id };
}
