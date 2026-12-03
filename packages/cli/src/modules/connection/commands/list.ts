import { Command } from "commander";
import {
  aliasForTemplateId,
  PROVIDER_TEMPLATE_IDS,
  type ConnectionView,
  type GrantScope,
  type GrantToolAccess,
} from "api-server-api";
import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import type { CompatService, ConfigService } from "../../cli/index.js";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { renderTable } from "../../shared/render-table.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { formatExpiry } from "../domain/credential-check.js";
import {
  defaultCell,
  defaultMarks,
  type DefaultMark,
} from "../domain/default-account.js";
import { grantReach } from "../domain/github-grant.js";
import { childrenOf, parentLabel } from "../domain/github-parent.js";
import { formatScope, scopeKindOf, scopeOf } from "../domain/github-scope.js";
import { formatToolAccess } from "../domain/grant-tool-access.js";
import { formatToolMode } from "../domain/tool-mode.js";
import type { ConnectionService } from "../services/connection-service.js";

const HEADER = [
  "ID",
  "NAME",
  "CATEGORY",
  "STATUS",
  "PROVIDER",
  "HOSTS",
  "EXPIRES",
  "SCOPE",
];

function sortViews(
  views: readonly ConnectionView[],
): readonly ConnectionView[] {
  return [...views].sort((a, b) => {
    const c = a.category.localeCompare(b.category);
    if (c !== 0) return c;
    const n = a.name.localeCompare(b.name);
    if (n !== 0) return n;
    return a.id.localeCompare(b.id);
  });
}

function providerCell({ provider, templateId }: ConnectionView): string {
  if (!provider) return aliasForTemplateId(templateId) ?? "—";
  const harnesses =
    provider.harnesses.length > 0 ? provider.harnesses.join(",") : "no harness";
  return `${provider.alias} (${harnesses})${provider.preferred ? " preferred" : ""}`;
}

function statusCell({ status, check, retiredHost }: ConnectionView): string {
  if (retiredHost) return `${status} (${retiredHost} retired)`;
  return check && check.status !== "passed"
    ? `${status} (check ${check.status})`
    : status;
}

type GrantAccess = ReadonlyMap<string, GrantToolAccess>;
/* UNIT_BOUNDARY_DESCRIPTION: the scope on one Agent's grant of each GitHub account it holds; null is a grant with none, which reaches everything the account does. */
type GrantScopes = ReadonlyMap<string, GrantScope | null>;

function scopeCell(
  c: ConnectionView,
  children: number,
  access?: GrantAccess,
  scopes?: GrantScopes,
): string {
  const granted = access?.get(c.id);
  if (granted) return formatToolAccess(granted);
  if (c.toolAccess) return formatToolMode(c.toolAccess.mode);
  if (!c.isParent) return formatScope(scopeOf(c), scopeKindOf(c));
  const scope = scopes?.get(c.id);
  if (scope !== undefined) return grantReach(c, scope);
  return children > 0
    ? `${parentLabel(c)} (${children} made from it by an earlier release)`
    : parentLabel(c);
}

function treeRows(
  views: readonly ConnectionView[],
): { view: ConnectionView; branch: string; children: number }[] {
  const listed = new Set(views.map((c) => c.id));
  const roots = sortViews(
    views.filter((c) => c.parentId === undefined || !listed.has(c.parentId)),
  );
  return roots.flatMap((root) => {
    const children = root.isParent ? childrenOf(views, root.id) : [];
    return [
      { view: root, branch: "", children: children.length },
      ...children.map((child, i) => ({
        view: child,
        branch: i === children.length - 1 ? "└─ " : "├─ ",
        children: 0,
      })),
    ];
  });
}

function tableFor(
  views: readonly ConnectionView[],
  marks?: ReadonlyMap<string, DefaultMark>,
  access?: GrantAccess,
  scopes?: GrantScopes,
): string {
  return renderTable([
    marks ? [...HEADER, "DEFAULT"] : HEADER,
    ...treeRows(views).map(({ view: c, branch, children }) => [
      c.id,
      `${branch}${c.name}`,
      c.category,
      statusCell(c),
      providerCell(c),
      c.hosts.join(","),
      c.check?.expiresAt ? formatExpiry(c.check.expiresAt) : "—",
      scopeCell(c, children, access, scopes),
      ...(marks ? [defaultCell(marks.get(c.id))] : []),
    ]),
  ]);
}

function withScope(
  views: readonly ConnectionView[],
  marks?: ReadonlyMap<string, DefaultMark>,
  access?: GrantAccess,
  scopes?: GrantScopes,
) {
  return views.map((c) => {
    const scope = scopeOf(c);
    const mark = marks?.get(c.id);
    const grantToolAccess = access?.get(c.id);
    const grantScope = scopes?.get(c.id);
    return {
      ...c,
      ...(scope && { scope }),
      ...(mark && { default: mark }),
      ...(grantToolAccess && { grantToolAccess }),
      ...(grantScope !== undefined && { grantScope }),
    };
  });
}

function onlyProviders(
  views: readonly ConnectionView[],
  providers: boolean | undefined,
): readonly ConnectionView[] {
  return providers
    ? views.filter(
        (c) =>
          c.provider !== undefined || PROVIDER_TEMPLATE_IDS.has(c.templateId),
      )
    : views;
}

export function buildListCommand(deps: {
  compatService: CompatService;
  configService: ConfigService;
  createAgentService: (host: string) => AgentService;
  createConnectionService: (host: string) => ConnectionService;
}): Command {
  return new Command("list")
    .description(
      "List team connections, or the connections granted to one Agent",
    )
    .argument("[agent]", "Agent Ref — name or 'agent-…' ID (optional)")
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option(
      "--providers",
      "list only model-provider connections, the ones `dam agent create --provider` takes",
    )
    .option(
      "--json",
      "emit raw JSON instead of the default table; a GitHub sign-in or installation carries isParent: true and, listed for an agent, " +
        "grantScope, the scope on that agent's grant, null when it reaches everything; " +
        "a connection an earlier release made from one carries parentId and scope { restricted, fullAccess?, account?, repositories?, repositoryIds?, permissions? }; " +
        "an MCP connection carries toolAccess { mode, modes, defaultMode, tools, listedAt, listError }, with mode allow-all, read-only or needs-approval; " +
        "a connection on a GitHub Enterprise host the server retired carries retiredHost; " +
        "a checked credential carries its last check { status: passed|failed|unchecked, account?, expiresAt?, scopes?, installedOn?, repositories?, repositoriesTruncated?, reason?, at }; " +
        "listed for an agent, a connection that shares its host with another granted one carries default { kind, scope, active }, " +
        "and an MCP connection the gateway reads carries that agent's grantToolAccess { read, write, overrides }, each rule allow, ask or block",
    )
    .addHelpText(
      "after",
      "\nListed for an agent, the SCOPE of a GitHub sign-in or GitHub App installation\n" +
        "is what that agent reaches through it: the scope on the agent's grant, or FULL\n" +
        "ACCESS for everything it reaches. Change it with\n" +
        "`dam connection scope <sign-in or installation> --agent <agent>`.\n" +
        "A connection that an earlier release made from a sign-in or installation is\n" +
        "listed under it until the platform turns it into a grant.\n" +
        "\nAn MCP connection's SCOPE is its tool mode: `allow all`, `read only` (only\n" +
        "the tools that read pass) or `needs approval` (the tools that read pass,\n" +
        "every other tool call waits until someone approves it). A Slack Account is\n" +
        "`read only` unless you choose another mode. Change it with\n" +
        "`dam connection scope <connection> --mode <mode>`;\n" +
        "`dam connection tools <connection>` lists its tools.\n" +
        "\nListed for an agent, an MCP connection's SCOPE is that agent's own tool\n" +
        "access, such as `read only`, `asks before writing` or `allows everything`,\n" +
        "with the number of tools that have their own rule; change it with\n" +
        "`dam connection scope <connection> --agent <agent>`.\n" +
        "\nEXPIRES is when the credential expires, as its last check found it.\n" +
        "\nPROVIDER names a model provider's alias, the harnesses that run on it, and\n" +
        "`preferred` on the one a plain `dam agent create` (no --provider, --template\n" +
        "or --kit) grants; the create's output names the one it granted.\n" +
        "\nListed for an agent, DEFAULT marks which of several GitHub accounts on one\n" +
        "host, or of several Object Storage connections, the agent acts as unless it\n" +
        "switches itself; change it with `dam connection default`.\n" +
        "\nExamples:\n" +
        "  dam connection list\n" +
        "  dam connection list --providers\n" +
        "  dam connection list my-agent\n" +
        "  dam connection list --json\n",
    )
    .action(
      async (
        ref: string | undefined,
        opts: { server?: string; json?: boolean; providers?: boolean },
      ) => {
        const host = await resolveActiveHost(deps, opts.server);
        const svc = deps.createConnectionService(host);

        if (ref === undefined) {
          const result = await svc.list();
          exitOnServiceError(result, host);
          const views = onlyProviders(result.value, opts.providers);
          if (opts.json) {
            return writeStdoutAndExit(
              `${JSON.stringify(withScope(views))}\n`,
              EXIT_SUCCESS,
            );
          }
          if (views.length === 0) {
            process.stderr.write(
              opts.providers
                ? "No model providers. See `dam connection templates --providers` for options, then `dam connection connect <id>`.\n"
                : "No connections. See `dam connection templates` for options, then `dam connection connect <id>`.\n",
            );
            process.exit(EXIT_SUCCESS);
          }
          return writeStdoutAndExit(tableFor(views), EXIT_SUCCESS);
        }

        const agent = await resolveAgentOrExit(
          deps.createAgentService(host),
          ref,
          host,
        );

        const [grantsRes, allRes] = await Promise.all([
          svc.agentGrants(agent.id),
          svc.list(),
        ]);
        exitOnServiceError(grantsRes, host);
        exitOnServiceError(allRes, host);

        const byId = new Map(allRes.value.map((c) => [c.id, c]));
        const granted: ConnectionView[] = [];
        const missing: string[] = [];
        for (const { connectionId } of grantsRes.value) {
          const view = byId.get(connectionId);
          if (view) granted.push(view);
          else missing.push(connectionId);
        }
        const marks = defaultMarks(granted, grantsRes.value);
        const access: GrantAccess = new Map(
          grantsRes.value.flatMap((g) =>
            g.toolAccess ? [[g.connectionId, g.toolAccess] as const] : [],
          ),
        );
        const scopes: GrantScopes = new Map(
          grantsRes.value.flatMap((g) =>
            byId.get(g.connectionId)?.isParent
              ? [[g.connectionId, g.scope ?? null] as const]
              : [],
          ),
        );
        const matched = onlyProviders(granted, opts.providers);

        if (opts.json) {
          return writeStdoutAndExit(
            `${JSON.stringify(withScope(matched, marks, access, scopes))}\n`,
            EXIT_SUCCESS,
          );
        }
        if (matched.length === 0 && missing.length === 0) {
          process.stderr.write(
            `Agent ${ref} has no ${opts.providers ? "model providers" : "connections"}. Grant one with \`dam connection grant ${ref} --connection <id>\`.\n`,
          );
          process.exit(EXIT_SUCCESS);
        }
        if (missing.length > 0) {
          process.stderr.write(
            `note: ${missing.length} granted connection(s) no longer exist: ${missing.join(", ")}\n`,
          );
        }
        if (matched.length > 0) {
          return writeStdoutAndExit(
            tableFor(matched, marks, access, scopes),
            EXIT_SUCCESS,
          );
        }
        process.exit(EXIT_SUCCESS);
      },
    );
}
