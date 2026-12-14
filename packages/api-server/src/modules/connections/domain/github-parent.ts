import type { Connection, ConnectionAuthConfig } from "api-server-api";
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

/* UNIT_BOUNDARY_DESCRIPTION: whether the inputs of a new GitHub App installation name what it reaches: full access, repositories or permissions. An installation is connected whole, so such inputs only say what the Agent that asks for the installation is given. */
export function namesInstallationReach(input: {
  fullAccess?: boolean | undefined;
  repositories?: string | undefined;
  repositoryIds?: string | undefined;
  permissions?: string | undefined;
}): boolean {
  return (
    input.fullAccess === true ||
    [input.repositories, input.repositoryIds, input.permissions].some(
      (value) => value !== undefined && value.trim() !== "",
    )
  );
}

export const INSTALLATION_CONNECTED_WHOLE =
  "A GitHub App installation is connected whole. Choose what an agent reaches when you add the installation to that agent.";

export function hasAppScope(scope: GitHubAppScope): boolean {
  return (
    scope.repositories !== undefined ||
    scope.repositoryIds !== undefined ||
    scope.permissions !== undefined
  );
}

type OAuthAuth = Extract<ConnectionAuthConfig, { kind: "oauth" }>;
type GitHubAppAuth = Extract<ConnectionAuthConfig, { kind: "github-app" }>;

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
