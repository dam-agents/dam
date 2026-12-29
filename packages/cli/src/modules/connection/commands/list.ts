import { Command } from "commander";
import {
  aliasForTemplateId,
  PROVIDER_TEMPLATE_IDS,
  type ConnectionView,
} from "api-server-api";
import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { renderTable } from "../../shared/render-table.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { formatExpiry } from "../domain/credential-check.js";
import {
  defaultCell,
  defaultMarks,
  type AgentGrant,
  type DefaultMark,
} from "../domain/default-account.js";
import { grantReach } from "../domain/github-grant.js";
import { childrenOf, parentLabel } from "../domain/github-parent.js";
import { formatScope, scopeKindOf, scopeOf } from "../domain/github-scope.js";
import { formatToolAccess } from "../domain/grant-tool-access.js";
import { formatToolMode } from "../domain/tool-mode.js";
import {
  readAgentGrants,
  refusedByServer,
} from "./resolve-agent-connections.js";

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

type GrantsById = ReadonlyMap<string, AgentGrant>;

function scopeCell(
  c: ConnectionView,
  children: number,
  grants?: GrantsById,
): string {
  const grant = grants?.get(c.id);
  if (grant?.toolAccess) return formatToolAccess(grant.toolAccess);
  if (c.toolAccess) return formatToolMode(c.toolAccess.mode);
  if (!c.isParent) return formatScope(scopeOf(c), scopeKindOf(c));
  if (grant !== undefined) return grantReach(c, grant.scope ?? null);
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
  grants?: GrantsById,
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
      scopeCell(c, children, grants),
      ...(marks ? [defaultCell(marks.get(c.id))] : []),
    ]),
  ]);
}

function withScope(
  views: readonly ConnectionView[],
  marks?: ReadonlyMap<string, DefaultMark>,
  grants?: GrantsById,
) {
  return views.map((c) => {
    const scope = scopeOf(c);
    const mark = marks?.get(c.id);
    const grant = grants?.get(c.id);
    const grantToolAccess = grant?.toolAccess;
    const grantScope =
      grant !== undefined && c.isParent ? (grant.scope ?? null) : undefined;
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

export function buildListCommand(
  deps: TrpcCommandDeps & {
    createAgentService: (host: string) => AgentService;
  },
): Command {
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
        "and an MCP connection the gateway reads carries that agent's grantToolAccess { read, write, overrides }, each rule allow, ask or block, " +
        "and an override { rule?, when } where some calls of the tool have rules of their own",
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
        const trpc = deps.buildTrpc(host);

        if (ref === undefined) {
          const result = await trpcCall(() => trpc.connections.list.query());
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
          readAgentGrants(trpc, agent.id),
          trpcCall(() => trpc.connections.list.query()),
        ]);
        exitOnServiceError(grantsRes, host);
        /* UNIT_BOUNDARY_DESCRIPTION: a caller the server refuses the account's connections, such as an Agent's own key, still reads what an Agent holds: each grant carries its connection, and those are shown. */
        const all = allRes.ok
          ? allRes.value
          : refusedByServer(allRes.error)
            ? grantsRes.value.flatMap((g) =>
                g.connection ? [g.connection] : [],
              )
            : null;
        if (all === null) exitOnServiceError(allRes, host);

        const byId = new Map((all ?? []).map((c) => [c.id, c]));
        const grantsById = new Map(
          grantsRes.value.map((g) => [g.connectionId, g]),
        );
        const granted: ConnectionView[] = [];
        const missing: string[] = [];
        for (const { connectionId } of grantsRes.value) {
          const view = byId.get(connectionId);
          if (view) granted.push(view);
          else missing.push(connectionId);
        }
        const marks = defaultMarks(granted, grantsById);
        const matched = onlyProviders(granted, opts.providers);

        if (opts.json) {
          return writeStdoutAndExit(
            `${JSON.stringify(withScope(matched, marks, grantsById))}\n`,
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
            tableFor(matched, marks, grantsById),
            EXIT_SUCCESS,
          );
        }
        process.exit(EXIT_SUCCESS);
      },
    );
}
