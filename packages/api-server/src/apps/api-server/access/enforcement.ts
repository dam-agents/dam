import { TRPCError } from "@trpc/server";
import {
  type AccountId,
  accountOfUser,
  authorize,
  denialError,
  rolesOn,
  type AccountResource,
  type AgentRef,
  type AgentResource,
  type Authenticated,
  type Call,
  type Decision,
  type Denial,
  type Permission,
  type Principal,
  type RequestAccess,
  type Resource,
  type Target,
} from "api-server-api";
import { match } from "ts-pattern";
import { securityLog } from "../../../core/security-log.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The one enforcement point. Every API call, socket
 * and file proxy asks it before any service of the request exists: it finds
 * the resources the call names, asks the one access decision for the
 * permission on each, records the decision, and answers what the request is
 * allowed, or throws the denial. Making, renaming and deleting an Agent are
 * decided on what holds it, never on the Agent. A call that names a record
 * that does not exist, one the caller holds no role on, or records of two accounts is told
 * "not found", the same answer for each, so a denial never shows that
 * someone else's record is there. One refusal is plain instead: a caller
 * that holds a role on an Agent, and none on what holds it, is told it may
 * not rename or delete that Agent, which it already sees. A request reaches every Agent of the
 * account it acts in only through the owner's role on it; through any other
 * role it reaches only the Agents it named.
 */
export type Decide = (
  caller: Authenticated,
  permission: Permission,
  target: Target,
  call: Call,
) => Promise<RequestAccess>;

/* UNIT_BOUNDARY_DESCRIPTION: which of some permissions the caller holds on one Agent, by the same decision, for a socket that screens each call it carries against what its caller holds. Nothing is recorded: the socket was admitted by `Decide`, and each refused call is answered on it. */
export type PermissionsOn = (
  caller: Authenticated,
  agentId: string,
  among: readonly Permission[],
) => Promise<ReadonlySet<Permission>>;

export interface Enforcement {
  decide: Decide;
  permissionsOn: PermissionsOn;
}

const INSTALL: Resource = { kind: "install" };

export function createEnforcement(deps: {
  resourcesOf: (ref: AgentRef) => Promise<readonly Resource[] | null>;
  agentResource: (agentId: string) => Promise<AgentResource | null>;
  subAgentsOf: (agentId: string) => Promise<readonly string[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: every Agent of an account, Apps and sub-agents included, with whether it carries the restricted mark; read only for a call made with a user's key. */
  agentsOfAccount: (
    account: AccountId,
  ) => Promise<readonly { id: string; restricted: boolean }[]>;
}): Enforcement {
  /* UNIT_BOUNDARY_DESCRIPTION: what a call across Agents names: for a user, their account; for an Agent, itself, and each of its sub-agents the same decision allows the permission on. The Agent itself is decided like any resource, so a permission it lacks on itself denies the call. A sub-agent it lacks the permission on is left out, since such a call asks for whatever the caller reaches: an Agent that makes a sub-agent keeps every call it could make before. */
  const acrossAgents = async (
    caller: Authenticated,
    permission: Permission,
  ): Promise<readonly Resource[] | null> => {
    const { principal } = caller;
    if (principal.kind === "user") return [ownAccountOf(principal)];
    const itself = await deps.agentResource(principal.id);
    if (itself === null) return null;
    const subAgents = await Promise.all(
      (await deps.subAgentsOf(principal.id)).map(deps.agentResource),
    );
    return [
      itself,
      ...subAgents.filter(
        (agent) =>
          agent !== null && authorize(caller, permission, agent).allowed,
      ),
    ] as readonly Resource[];
  };

  /* UNIT_BOUNDARY_DESCRIPTION: what holds an Agent: its parent, for a sub-agent, else its account. Renaming and deleting an Agent are decided here, so an Agent is never decided on itself for them. The parent is the one the Agent's own resource names, which counts only while it exists inside the Agent's account: a sub-agent whose parent is gone is held by its account, where only its owner has a role. A parent that goes between the two reads answers nothing. */
  const holderOf = async (
    agentId: string,
  ): Promise<readonly Resource[] | null> => {
    const agent = await deps.agentResource(agentId);
    if (agent === null) return null;
    if (agent.parent === null) return [agent.account];
    const parent = await deps.agentResource(agent.parent);
    return parent === null || parent.account.id !== agent.account.id
      ? null
      : [parent];
  };

  const named = (
    caller: Authenticated,
    permission: Permission,
    target: Target,
  ): Promise<readonly Resource[] | null> =>
    match(target)
      .with({ on: "install" }, () => Promise.resolve([INSTALL]))
      .with({ on: "account" }, () =>
        Promise.resolve([ownAccountOf(caller.principal)]),
      )
      .with({ on: "agents" }, () => acrossAgents(caller, permission))
      .with({ on: "agent" }, ({ agent }) => deps.resourcesOf(agent))
      .with({ on: "holder" }, ({ agentId }) => holderOf(agentId))
      .exhaustive();

  /* UNIT_BOUNDARY_DESCRIPTION: whether the caller holds some role on an Agent, and so already knows it is there. */
  const sees = async (caller: Authenticated, agentId: string) => {
    const agent = await deps.agentResource(agentId);
    return agent !== null && rolesOn(caller.principal, agent).length > 0;
  };

  const permissionsOn: PermissionsOn = async (caller, agentId, among) => {
    const agent = await deps.agentResource(agentId);
    if (agent === null) return new Set();
    return new Set(among.filter((p) => authorize(caller, p, agent).allowed));
  };

  const decide: Decide = async (caller, permission, target, call) => {
    const resources = await named(caller, permission, target);
    const decided = (resources ?? []).map((resource) => ({
      resource,
      decision: authorize(caller, permission, resource),
    }));
    const notFound = (cause: NotFoundCause): never => {
      record(caller, call, { notFound: cause, permission });
      throw new TRPCError({ code: "NOT_FOUND", message: "not found" });
    };
    const [first] = decided;
    if (first === undefined) return notFound("missing");
    if (target.on === "agent" || target.on === "holder") {
      if (!holdsRoleOnEach(decided)) {
        if (target.on === "holder" && (await sees(caller, target.agentId)))
          return refusedByHolder(caller, permission, call, first.decision);
        return notFound("noRole");
      }
      if (!inOneAccount(caller.principal, decided))
        return notFound("twoAccounts");
    }
    const access = await withoutRestricted(
      caller,
      allowedOrThrown(caller, permission, call, first, decided),
    );
    if (target.on === "holder" && access.withheld?.includes(target.agentId))
      return refusedRestricted(caller, permission, call, target.agentId);
    return target.on === "holder"
      ? reachingHeld(access, target.agentId)
      : access;
  };

  /* UNIT_BOUNDARY_DESCRIPTION: a user's key never reaches a Restricted Agent, also where its role on the account reaches every Agent: such a request reaches the account's other Agents by name, and names the ones it leaves out. An account without a Restricted Agent keeps reaching every Agent. A user signed in and an Agent's key are left as decided: the one decision has already kept an Agent's key to itself and its sub-agents. */
  const withoutRestricted = async (
    caller: Authenticated,
    access: RequestAccess,
  ): Promise<RequestAccess> => {
    if (caller.credential.kind !== "userKey" || access.agents !== "*")
      return access;
    const agents = await deps.agentsOfAccount(access.account);
    const withheld = agents.filter((a) => a.restricted).map((a) => a.id);
    if (withheld.length === 0) return access;
    return {
      ...access,
      agents: agents.filter((a) => !a.restricted).map((a) => a.id),
      withheld,
    };
  };

  return { decide, permissionsOn };
}

interface Decided {
  resource: Resource;
  decision: Decision;
}

/* UNIT_BOUNDARY_DESCRIPTION: the refusal of a user's key that would rename or delete a Restricted Agent through the owner's role on its account: no key acts on a Restricted Agent. */
function refusedRestricted(
  caller: Authenticated,
  permission: Permission,
  call: Call,
  agentId: string,
): never {
  const denial: Denial = {
    principal: caller.principal,
    permission,
    resource: { kind: "agent", id: agentId },
    reason: "restrictedSignedInOnly",
  };
  record(caller, call, { denial });
  throw denialError(denial);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The refusal of a call that is decided on the
 * account and names Agents of it in its input, when the request's user key
 * is withheld from one of them because it is a Restricted Agent. Such a call
 * reaches the Agent through the owner's role on the account, never through a
 * decision on the Agent, so the services of the request ask here before they
 * act, and the refusal is recorded like every other denial.
 */
export function refuseWithheld(
  caller: Authenticated,
  access: RequestAccess,
  permission: Permission,
  agentIds: string | readonly string[],
  call: Call,
): void {
  const named = typeof agentIds === "string" ? [agentIds] : agentIds;
  const withheld = named.find((id) => access.withheld?.includes(id));
  if (withheld !== undefined)
    refusedRestricted(caller, permission, call, withheld);
}

/* UNIT_BOUNDARY_DESCRIPTION: a call decided on what holds an Agent acts on the Agent it named, so the request reaches that Agent too, beside its holder. */
function reachingHeld(access: RequestAccess, agentId: string): RequestAccess {
  return access.agents === "*" || access.agents.includes(agentId)
    ? access
    : { ...access, agents: [...access.agents, agentId] };
}

/* UNIT_BOUNDARY_DESCRIPTION: the refusal for a caller that holds a role on the Agent it named and none on what holds it: an Agent asked to rename or delete itself, or an editor asked to delete the Agent they edit. It is refused in plain words, since "not found" would hide nothing from a caller that sees the Agent, and would read as "already deleted". The record names the holder the caller has no role on. */
function refusedByHolder(
  caller: Authenticated,
  permission: Permission,
  call: Call,
  onHolder: Decision,
): never {
  if (!onHolder.allowed) record(caller, call, { denial: onHolder.denial });
  throw new TRPCError({
    code: "FORBIDDEN",
    message: `"${permission}" on this agent belongs to what holds it: its parent, or its owner.`,
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: why a call was told "not found": nothing it named exists, the caller holds no role on a record it named, or the records it named are in two accounts. The caller reads the same answer for each; only the security record tells them apart. */
type NotFoundCause = "missing" | "noRole" | "twoAccounts";

/* UNIT_BOUNDARY_DESCRIPTION: whether the caller holds some role on every record a call on an Agent names. */
function holdsRoleOnEach(decided: readonly Decided[]): boolean {
  return decided.every(
    ({ decision }) => decision.allowed || decision.denial.reason !== "noRole",
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: whether every record a call on an Agent names is in one account, so the request acts in one account only. */
function inOneAccount(
  principal: Principal,
  decided: readonly Decided[],
): boolean {
  const accounts = new Set(
    decided.map(({ resource }) => accountIdOf(principal, resource)),
  );
  return accounts.size === 1;
}

function allowedOrThrown(
  caller: Authenticated,
  permission: Permission,
  call: Call,
  first: Decided,
  decided: readonly Decided[],
): RequestAccess {
  for (const { decision } of decided)
    if (!decision.allowed) {
      record(caller, call, { denial: decision.denial });
      throw denialError(decision.denial);
    }
  const roles = decided.map(({ decision }) =>
    decision.allowed ? decision.role : null,
  );
  if (call.type === "mutation" && roles.some((role) => role !== "owner"))
    record(caller, call, { allowed: decided, permission });
  const account = accountIdOf(caller.principal, first.resource);
  const agents =
    first.resource.kind === "install"
      ? []
      : roles.every((role) => role === "owner")
        ? ("*" as const)
        : decided.flatMap(({ resource }) =>
            resource.kind === "agent" ? [resource.id] : [],
          );
  return { actor: caller.principal, account, agents };
}

function ownAccountOf(principal: Principal): AccountResource {
  return principal.kind === "user"
    ? { kind: "account", id: accountOfUser(principal.id), owner: principal.id }
    : principal.account;
}

function accountIdOf(principal: Principal, resource: Resource) {
  return match(resource)
    .with({ kind: "install" }, () => ownAccountOf(principal).id)
    .with({ kind: "account" }, (account) => account.id)
    .with({ kind: "agent" }, (agent) => agent.account.id)
    .with(
      { kind: "environment" },
      (environment) => environment.agent.account.id,
    )
    .with({ kind: "artifact" }, ({ holder }) =>
      holder.kind === "agent" ? holder.account.id : holder.id,
    )
    .exhaustive();
}

/* UNIT_BOUNDARY_DESCRIPTION: the security record of a decision: every denial, and every change allowed through a role other than the owner's, naming who acted, the permission, the resource and the call. */
function record(
  caller: Authenticated,
  call: Call,
  outcome:
    | { denial: Denial }
    | { notFound: NotFoundCause; permission: Permission }
    | { allowed: readonly Decided[]; permission: Permission },
): void {
  const { principal } = caller;
  const who = {
    category: "authz" as const,
    actor: principal.id,
    actorKind: principal.kind,
  };
  const procedure = {
    procedure: call.path,
    credential: caller.credential.kind,
  };
  if ("denial" in outcome) {
    const { denial } = outcome;
    securityLog("warn", "access.deny", {
      ...who,
      decision: "deny",
      result: "failure",
      reason: denial.reason,
      ...(denial.resource.kind === "agent"
        ? { agentId: denial.resource.id }
        : {}),
      target: denial.resource.kind,
      detail: { ...procedure, permission: denial.permission },
    });
    return;
  }
  if ("notFound" in outcome) {
    securityLog("warn", "access.deny", {
      ...who,
      decision: "deny",
      result: "failure",
      reason: "notFound",
      detail: {
        ...procedure,
        permission: outcome.permission,
        cause: outcome.notFound,
      },
    });
    return;
  }
  for (const { resource, decision } of outcome.allowed)
    securityLog("info", "access.allow", {
      ...who,
      decision: "allow",
      result: "success",
      ...(resource.kind === "agent" ? { agentId: resource.id } : {}),
      target: resource.kind,
      detail: {
        ...procedure,
        permission: outcome.permission,
        role: decision.allowed ? decision.role : null,
        ...(resource.kind === "agent"
          ? { accountOwner: resource.account.owner }
          : {}),
      },
    });
}
