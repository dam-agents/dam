import type { ConnectionView, GrantScope } from "api-server-api";

import { formatScope, type ScopeKind, scopeOf } from "./github-scope.js";

/** UNIT_BOUNDARY_DESCRIPTION: the kind of GitHub account a Connection is, when it is one an Agent holds through a grant with its own scope: a sign-in or an App installation. */
export function grantScopeKindOf(view: ConnectionView): ScopeKind | undefined {
  if (!view.isParent) return undefined;
  return view.authKind === "github-app" ? "github-app" : "github-user-token";
}

/* UNIT_BOUNDARY_DESCRIPTION: an Agent's grant of a GitHub account, read as the view of a connection that reaches the same, so the scope it shows and the flags that change it are the ones a connection's scope uses. A grant with no scope reaches everything the account does. */
export function grantAsView(
  account: ConnectionView,
  scope: GrantScope | null,
): ConnectionView {
  const view: ConnectionView = { ...account };
  delete view.isParent;
  delete view.fullAccess;
  delete view.githubAppScope;
  if (scope === null)
    return {
      ...view,
      ...(view.authKind === "oauth" ? { githubUserToken: {} } : {}),
      fullAccess: true,
    };
  if (scope.kind === "github-sign-in")
    return { ...view, githubUserToken: { scope: scope.scope } };
  if (scope.kind === "github-installation")
    return { ...view, githubAppScope: scope.scope };
  return view;
}

/* UNIT_BOUNDARY_DESCRIPTION: what one Agent reaches through a GitHub account, as one line: the scope on its grant, or full access for a grant with none. */
export function grantReach(
  account: ConnectionView,
  scope: GrantScope | null,
): string {
  return formatScope(
    scopeOf(grantAsView(account, scope)),
    grantScopeKindOf(account),
  );
}
