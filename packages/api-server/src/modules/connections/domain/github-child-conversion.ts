import type { Connection, GrantScope } from "api-server-api";

/* UNIT_BOUNDARY_DESCRIPTION: one Agent's grant of a connection made from a GitHub account, as the conversion reads it. */
export interface ChildGrant {
  agentId: string;
  connectionId: string;
  grantedAt: Date;
  preferred: boolean;
}

export interface ConvertedGrant {
  agentId: string;
  /* UNIT_BOUNDARY_DESCRIPTION: the scope of the Agent's grant of the account: exactly the scope of the connection it keeps, or null when that connection had full access. */
  scope: GrantScope | null;
  preferred: boolean;
  keptChildId: string;
  droppedChildIds: string[];
}

export interface ChildConversionPlan {
  grants: ConvertedGrant[];
  /* UNIT_BOUNDARY_DESCRIPTION: connections made from the account that go: every one whose reach is known, whether an Agent holds it or not. */
  removedChildIds: string[];
  /* UNIT_BOUNDARY_DESCRIPTION: connections that say neither what they reach nor that they have full access. Their reach cannot be read, so they are left as they are, with their grants. */
  unconvertibleChildIds: string[];
}

/* UNIT_BOUNDARY_DESCRIPTION: what a connection made from a GitHub account reaches, as the scope of a grant of the account: its own scope, null for full access named on it, or undefined when it names neither and so cannot be converted. */
export function childGrantScope(
  child: Connection,
): GrantScope | null | undefined {
  const auth = child.auth;
  if (auth.kind === "oauth") {
    if (auth.githubUserTokenScope)
      return { kind: "github-sign-in", scope: auth.githubUserTokenScope };
    return auth.fullAccess ? null : undefined;
  }
  if (auth.kind === "github-app") {
    const scope = {
      ...(auth.repositories?.length ? { repositories: auth.repositories } : {}),
      ...(auth.repositoryIds?.length
        ? { repositoryIds: auth.repositoryIds }
        : {}),
      ...(auth.permissions && Object.keys(auth.permissions).length > 0
        ? { permissions: auth.permissions }
        : {}),
    };
    if (Object.keys(scope).length > 0)
      return { kind: "github-installation", scope };
    return auth.fullAccess ? null : undefined;
  }
  return undefined;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: decides how the connections made from one GitHub
 * account become grants of the account itself, one per Agent.
 *
 * The rule that makes it safe: an Agent's new grant carries exactly the scope
 * of one connection that Agent already held, never a combination of several.
 * An Agent that held several connections of the account keeps the one it had
 * as its default, else the one it was given first, and loses the others; two
 * scopes are never merged, because the merged scope would reach what neither
 * did. An Agent that already holds the account itself keeps that grant as it
 * is. An Agent that held nothing gets nothing.
 */
export function planChildConversion(
  children: readonly Connection[],
  childGrants: readonly ChildGrant[],
  holdsAccount: ReadonlySet<string>,
): ChildConversionPlan {
  const scopes = new Map<string, GrantScope | null>();
  const unconvertibleChildIds: string[] = [];
  for (const child of children) {
    const scope = childGrantScope(child);
    if (scope === undefined) unconvertibleChildIds.push(child.id);
    else scopes.set(child.id, scope);
  }

  const byAgent = new Map<string, ChildGrant[]>();
  for (const grant of childGrants) {
    if (!scopes.has(grant.connectionId)) continue;
    byAgent.set(grant.agentId, [...(byAgent.get(grant.agentId) ?? []), grant]);
  }

  const grants: ConvertedGrant[] = [];
  for (const [agentId, held] of byAgent) {
    if (holdsAccount.has(agentId)) continue;
    const [kept, ...dropped] = [...held].sort(
      (a, b) =>
        Number(b.preferred) - Number(a.preferred) ||
        a.grantedAt.getTime() - b.grantedAt.getTime() ||
        (a.connectionId < b.connectionId ? -1 : 1),
    );
    if (!kept) continue;
    grants.push({
      agentId,
      scope: scopes.get(kept.connectionId) ?? null,
      preferred: kept.preferred,
      keptChildId: kept.connectionId,
      droppedChildIds: dropped.map((g) => g.connectionId),
    });
  }
  return {
    grants: grants.sort((a, b) => (a.agentId < b.agentId ? -1 : 1)),
    removedChildIds: [...scopes.keys()],
    unconvertibleChildIds,
  };
}
