import type { ConnectionView, GrantScope } from "api-server-api";

import {
  connectionScopeSummary,
  type FullAccessChoice,
  fullAccessLine,
} from "./github-access.js";
import {
  type AppScopeChoice,
  readPermissions,
  readRepositoryIds,
} from "./github-app-scope-fields.js";
import type { UserTokenScopeChoice } from "./github-user-token-scope.js";

const nonEmpty = <T>(items: T[]): [T, ...T[]] | undefined =>
  items.length > 0 ? (items as [T, ...T[]]) : undefined;

const permissionsOf = (raw: string | undefined) => {
  const permissions = readPermissions(raw ?? "");
  return Object.keys(permissions).length > 0 ? permissions : undefined;
};

/* UNIT_BOUNDARY_DESCRIPTION: the scope one Agent's grant of a GitHub sign-in carries, from what the owner chose in the dialog: an account with its repositories and permissions, or null for full access, which a grant says by carrying no scope. */
export function signInGrantScope(
  choice: FullAccessChoice | UserTokenScopeChoice,
): GrantScope | null {
  if ("fullAccess" in choice) return null;
  const repositoryIds = nonEmpty(readRepositoryIds(choice.repositoryIds ?? ""));
  const permissions = permissionsOf(choice.permissions);
  return {
    kind: "github-sign-in",
    scope: {
      targetId: choice.targetId,
      ...(repositoryIds ? { repositoryIds } : {}),
      ...(permissions ? { permissions } : {}),
    },
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the scope one Agent's grant of a GitHub App installation carries, from what the owner chose in the dialog: repositories and permissions, or null for the whole installation. */
export function installationGrantScope(
  choice: FullAccessChoice | AppScopeChoice,
): GrantScope | null {
  if ("fullAccess" in choice) return null;
  const repositories = nonEmpty(
    (choice.repositories ?? "").split(/\s+/).filter(Boolean),
  );
  const repositoryIds = nonEmpty(readRepositoryIds(choice.repositoryIds ?? ""));
  const permissions = permissionsOf(choice.permissions);
  return {
    kind: "github-installation",
    scope: {
      ...(repositories ? { repositories } : {}),
      ...(repositoryIds ? { repositoryIds } : {}),
      ...(permissions ? { permissions } : {}),
    },
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: what one Agent's grant of a GitHub sign-in or installation reaches, in the words a connection made from it uses: the account, repositories and permissions of its scope, or full access when the grant carries none. */
export function githubGrantReach(
  connection: Pick<ConnectionView, "authKind">,
  scope: GrantScope | undefined,
): { text: string; title?: string } {
  const scoped =
    scope?.kind === "github-sign-in"
      ? { githubUserToken: { scope: scope.scope } }
      : scope?.kind === "github-installation"
        ? { githubAppScope: scope.scope }
        : null;
  const text = scoped && connectionScopeSummary(scoped);
  if (!scoped || !text) return { text: fullAccessLine(connection) };
  const title = connectionScopeSummary(scoped, "list");
  return { text, ...(title && title !== text ? { title } : {}) };
}
