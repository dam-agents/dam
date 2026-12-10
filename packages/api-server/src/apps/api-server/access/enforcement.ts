import { TRPCError } from "@trpc/server";
import {
  accountOfUser,
  authorize,
  denialError,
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
 * allowed, or throws the denial. A call that names a record that does not
 * exist, one the caller holds no role on, or records of two accounts is told
 * "not found", the same answer for each, so a denial never shows that
 * someone else's record is there. A request reaches every Agent of the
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
}): Enforcement {
  /* UNIT_BOUNDARY_DESCRIPTION: what a call across Agents names: for a user, their account; for an Agent, itself. Sub-agents join this list once a stored relationship names them. */
  const acrossAgents = async (
    principal: Principal,
  ): Promise<readonly Resource[] | null> => {
    if (principal.kind === "user") return [ownAccountOf(principal)];
    const itself = await deps.agentResource(principal.id);
    return itself === null ? null : [itself];
  };

  const named = (
    principal: Principal,
    target: Target,
  ): Promise<readonly Resource[] | null> =>
    match(target)
      .with({ on: "install" }, () => Promise.resolve([INSTALL]))
      .with({ on: "account" }, () => Promise.resolve([ownAccountOf(principal)]))
      .with({ on: "agents" }, () => acrossAgents(principal))
      .with({ on: "agent" }, ({ agent }) => deps.resourcesOf(agent))
      .exhaustive();

  const permissionsOn: PermissionsOn = async (caller, agentId, among) => {
    const agent = await deps.agentResource(agentId);
    if (agent === null) return new Set();
    return new Set(among.filter((p) => authorize(caller, p, agent).allowed));
  };

  const decide: Decide = async (caller, permission, target, call) => {
    const resources = await named(caller.principal, target);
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
    if (target.on === "agent") {
      if (!holdsRoleOnEach(decided)) return notFound("noRole");
      if (!inOneAccount(caller.principal, decided))
        return notFound("twoAccounts");
    }
    return allowedOrThrown(caller, permission, call, first, decided);
  };

  return { decide, permissionsOn };
}

interface Decided {
  resource: Resource;
  decision: Decision;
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
