import type { ConnectionView, GrantScope } from "api-server-api";

import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import {
  formatScope,
  hasScopeFlags,
  resolveAppScope,
  resolveUserTokenScope,
  type ScopeFlags,
  type ScopeKind,
  scopeOf,
} from "../domain/github-scope.js";
import type { ConnectionService } from "../services/connection-service.js";
import { readBackWarning } from "./connect-from.js";

const words = (raw: string | undefined): string[] =>
  (raw ?? "").split(/[\s,]+/).filter(Boolean);

const nonEmpty = <T>(items: T[]): [T, ...T[]] | undefined =>
  items.length > 0 ? (items as [T, ...T[]]) : undefined;

function permissionsOf(
  raw: string | undefined,
): Record<string, string> | undefined {
  const pairs = words(raw).flatMap((pair) => {
    const at = pair.indexOf(":");
    return at < 1 ? [] : [[pair.slice(0, at), pair.slice(at + 1)] as const];
  });
  return pairs.length > 0 ? Object.fromEntries(pairs) : undefined;
}

/** UNIT_BOUNDARY_DESCRIPTION: the kind of GitHub account a Connection is, when it is one an Agent holds through a grant with its own scope: a sign-in or an App installation. */
export function grantScopeKindOf(view: ConnectionView): ScopeKind | undefined {
  if (!view.isParent) return undefined;
  return view.authKind === "github-app" ? "github-app" : "github-user-token";
}

/* UNIT_BOUNDARY_DESCRIPTION: an Agent's grant of a GitHub account, read as the view of a connection that reaches the same, so the scope it shows and the flags that change it are the ones a connection's scope uses. */
function grantAsView(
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

/** UNIT_BOUNDARY_DESCRIPTION: shows or sets what one Agent reaches through a GitHub sign-in or App installation: the scope on that Agent's grant. The scope flags and their checks are the ones a connection's scope takes. An Agent that does not hold the account is given it with the scope in one step. Full access is named with --full-access, and for an Agent that does not hold the account yet it is given by a plain grant. The server lets only a signed-in owner set a scope. */
export async function scopeGrantGithubAccess(deps: {
  createAgentService: (host: string) => AgentService;
  svc: ConnectionService;
  host: string;
  connection: ConnectionView;
  kind: ScopeKind;
  agentRef: string;
  flags: ScopeFlags;
  fullAccess: boolean;
  json: boolean;
}): Promise<never> {
  const { svc, host, connection, kind, flags, fullAccess, json } = deps;
  const agent = await resolveAgentOrExit(
    deps.createAgentService(host),
    deps.agentRef,
    host,
  );
  const stored = async (): Promise<GrantScope | null | undefined> => {
    const grants = await svc.agentGrants(agent.id);
    exitOnServiceError(grants, host);
    const grant = grants.value.find((g) => g.connectionId === connection.id);
    return grant === undefined ? undefined : (grant.scope ?? null);
  };
  const held = await stored();
  const changing = fullAccess || hasScopeFlags(flags);

  if (held === undefined && (!changing || fullAccess)) {
    process.stderr.write(
      `error: ${agent.name} does not hold ${connection.name}\n` +
        (fullAccess
          ? `hint: \`dam connection grant ${agent.name} --connection ${connection.name}\` gives it full access\n`
          : `hint: pass what it may reach, e.g. \`dam connection scope ${connection.name} --agent ${agent.name} --repositories <names> --permissions contents:read\`\n`),
    );
    process.exit(EXIT_INVALID_INPUT);
  }

  let access: GrantScope | null = held ?? null;
  if (changing) {
    const current =
      held === undefined ? undefined : scopeOf(grantAsView(connection, held));
    let sent: GrantScope | null;
    if (fullAccess) {
      sent = null;
    } else if (kind === "github-user-token") {
      const probe = await svc.probeGitHubUserToken(connection.id);
      exitOnServiceError(probe, host);
      const resolved = resolveUserTokenScope(probe.value, current, flags);
      if (!resolved.ok || resolved.value.targetId === undefined) {
        process.stderr.write(
          `error: ${resolved.ok ? "name the account the agent reaches with --account" : resolved.error}\n`,
        );
        process.exit(EXIT_INVALID_INPUT);
      }
      const repositoryIds = nonEmpty(
        words(resolved.value.repositoryIds).map(Number),
      );
      const permissions = permissionsOf(resolved.value.permissions);
      sent = {
        kind: "github-sign-in",
        scope: {
          targetId: resolved.value.targetId,
          ...(repositoryIds ? { repositoryIds } : {}),
          ...(permissions ? { permissions } : {}),
        },
      };
    } else {
      const resolved = resolveAppScope(current, flags);
      if (!resolved.ok) {
        process.stderr.write(`error: ${resolved.error}\n`);
        process.exit(EXIT_INVALID_INPUT);
      }
      const repositories = nonEmpty(words(resolved.value.repositories));
      const repositoryIds = nonEmpty(
        words(resolved.value.repositoryIds).map(Number),
      );
      const permissions = permissionsOf(resolved.value.permissions);
      if (!repositories && !repositoryIds && !permissions) {
        process.stderr.write(
          "error: that would leave the agent with no limit at all; pass --full-access to give it the whole installation\n",
        );
        process.exit(EXIT_INVALID_INPUT);
      }
      sent = {
        kind: "github-installation",
        scope: {
          ...(repositories ? { repositories } : {}),
          ...(repositoryIds ? { repositoryIds } : {}),
          ...(permissions ? { permissions } : {}),
        },
      };
    }
    const res = await svc.setGrantScope({
      agentId: agent.id,
      connectionId: connection.id,
      scope: sent,
    });
    exitOnServiceError(res, host);
    const read = await stored();
    if (read === undefined)
      process.stderr.write(
        readBackWarning(
          connection.name,
          "its grant to the agent was not found",
          "changing",
        ),
      );
    access = read === undefined ? sent : read;
  }

  if (json) {
    return writeStdoutAndExit(
      `${JSON.stringify({ ...(changing ? { ok: true } : {}), id: connection.id, name: connection.name, kind: "grant-scope", agentId: agent.id, agentName: agent.name, scope: access })}\n`,
      EXIT_SUCCESS,
    );
  }
  const reach = formatScope(scopeOf(grantAsView(connection, access)), kind);
  return writeStdoutAndExit(
    `${changing ? "✓ Set " : ""}${connection.name} (${connection.id}) for ${agent.name}: ${reach}\n`,
    EXIT_SUCCESS,
  );
}
