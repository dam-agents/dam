import type {
  Connection,
  ConnectionAuthConfig,
  GitHubUserTokenScope,
  SecretRef,
} from "api-server-api";
import type { GitHubAppScope } from "./github-app-scope.js";
import { supportsGitHubUserTokenScope } from "./github-user-token-scope.js";

const GITHUB_APP_TEMPLATE_IDS = new Set([
  "github-app",
  "github-enterprise-app",
]);

export function splitsIntoParent(
  templateId: string,
  authKind: ConnectionAuthConfig["kind"],
): boolean {
  return (
    (authKind === "oauth" && supportsGitHubUserTokenScope(templateId)) ||
    (authKind === "github-app" && GITHUB_APP_TEMPLATE_IDS.has(templateId))
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: whether an Agent may hold a Connection itself. A GitHub sign-in or App installation may be held: its grant carries the Agent's scope and names a token made for it, never the parent's own credential. */
export function isGrantable(
  conn: Pick<Connection, "isParent"> & { auth: { kind: string } },
): boolean {
  return conn.isParent !== true || isGitHubParent(conn);
}

/* UNIT_BOUNDARY_DESCRIPTION: a GitHub parent: a sign-in or an App installation, whose grants each name a token for their scope. */
export function isGitHubParent(
  conn: Pick<Connection, "isParent"> & { auth: { kind: string } },
): boolean {
  return isGitHubSignIn(conn) || isGitHubInstallation(conn);
}

/* UNIT_BOUNDARY_DESCRIPTION: a GitHub App installation: the parent that holds the App's key, which every grant's installation token and every connection made from it come from. */
export function isGitHubInstallation(
  conn: Pick<Connection, "isParent"> & { auth: { kind: string } },
): boolean {
  return conn.isParent === true && conn.auth.kind === "github-app";
}

/* UNIT_BOUNDARY_DESCRIPTION: a GitHub sign-in: the parent an OAuth sign-in through a GitHub App makes, whose user token every grant's token and every connection made from it come from. */
export function isGitHubSignIn(
  conn: Pick<Connection, "isParent"> & { auth: { kind: string } },
): boolean {
  return conn.isParent === true && conn.auth.kind === "oauth";
}

export function hasAppScope(scope: GitHubAppScope): boolean {
  return (
    scope.repositories !== undefined ||
    scope.repositoryIds !== undefined ||
    scope.permissions !== undefined
  );
}

type OAuthAuth = Extract<ConnectionAuthConfig, { kind: "oauth" }>;
type GitHubAppAuth = Extract<ConnectionAuthConfig, { kind: "github-app" }>;

export type ChildScope =
  | { fullAccess: true }
  | { userTokenScope: GitHubUserTokenScope }
  | { appScope: GitHubAppScope };

export function childScopeOf(input: {
  fullAccess?: boolean | undefined;
  userTokenScope?: GitHubUserTokenScope | undefined;
  appScope?: GitHubAppScope | undefined;
}): ChildScope {
  const narrowed =
    input.userTokenScope !== undefined ||
    (input.appScope !== undefined && hasAppScope(input.appScope));
  if (input.fullAccess && narrowed) {
    throw new Error(
      "Choose either full access or the repositories and permissions, not both.",
    );
  }
  if (input.fullAccess) return { fullAccess: true };
  if (input.userTokenScope) return { userTokenScope: input.userTokenScope };
  if (input.appScope && hasAppScope(input.appScope)) {
    return { appScope: input.appScope };
  }
  throw new Error(
    "Choose what this connection reaches — an account, repositories and permissions — or pick full access.",
  );
}

export function withoutScope<A extends OAuthAuth | GitHubAppAuth>(auth: A): A {
  const next = { ...auth };
  delete next.fullAccess;
  if (next.kind === "oauth") {
    delete next.githubUserTokenScope;
  } else {
    delete next.repositories;
    delete next.repositoryIds;
    delete next.permissions;
  }
  return next;
}

export function withoutParentScope<A extends OAuthAuth | GitHubAppAuth>(
  conn: Pick<Connection, "isParent">,
  auth: A,
): A {
  return conn.isParent ? withoutScope(auth) : auth;
}

export function withScope<A extends OAuthAuth | GitHubAppAuth>(
  auth: A,
  scope: ChildScope,
): A {
  const next = withoutScope(auth);
  if ("fullAccess" in scope) return { ...next, fullAccess: true };
  if ("userTokenScope" in scope && next.kind === "oauth") {
    return { ...next, githubUserTokenScope: scope.userTokenScope };
  }
  if ("appScope" in scope && next.kind === "github-app") {
    return { ...next, ...scope.appScope };
  }
  throw new Error(`a ${next.kind} scope does not fit this connection`);
}

export function childAuthOf(
  parent: ConnectionAuthConfig,
  scope: ChildScope,
  tokenRef: SecretRef,
  connectedAt: number,
): OAuthAuth | GitHubAppAuth {
  if (parent.kind !== "oauth" && parent.kind !== "github-app") {
    throw new Error(
      `a ${parent.kind} connection has no connections made from it`,
    );
  }
  const base = { ...withoutScope(parent), accessTokenRef: tokenRef };
  delete base.expiresAt;
  delete base.refreshFailedAt;
  delete base.refreshBackoff;
  delete base.derived;
  if (base.kind === "oauth") delete base.refreshTokenRef;
  return withScope({ ...base, connectedAt }, scope);
}
