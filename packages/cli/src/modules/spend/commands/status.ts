import { Command } from "commander";
import {
  formatLocalResetTime,
  formatSpendAmount,
  type SpendBindingKind,
  type SpendCeilingSource,
  type SpendCeilingView,
  type SpendLimitState,
  type SpendLimitView,
  type SpendStatus,
} from "api-server-api";
import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { renderTable } from "../../shared/render-table.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";

const CEILING_SOURCES: Readonly<Record<SpendCeilingSource, string>> = {
  default: "the platform default",
  operator: "set for you by your operator",
};

const STATE_LABELS: Readonly<Record<SpendLimitState, string>> = {
  ok: "ok",
  warn: "80% or more used",
  reached: "reached",
};

const UNITS_NOTE =
  "The Agent spend limit, your spend limit (all Agents) and the spend ceiling count paid API spend in US dollars only. The Claude subscription and Bob count only in their Connection limits, for one Agent or for all your Agents.";

/* UNIT_BOUNDARY_DESCRIPTION: whether a limit is set on another Agent than the one shown: a sub-agent's view lists its parent's limits, which count its calls too. */
function isParents(limit: SpendLimitView, agentId: string | undefined) {
  const scope = limit.scope;
  return (
    agentId !== undefined &&
    (scope.kind === "agent" || scope.kind === "connection") &&
    scope.agentId !== agentId
  );
}

function limitName(
  limit: SpendLimitView,
  connectionNames: ReadonlyMap<string, string>,
  agentId: string | undefined,
): string {
  const scope = limit.scope;
  const whose = isParents(limit, agentId) ? "Parent's " : "";
  switch (scope.kind) {
    case "agent":
      return whose ? "Parent's Agent spend limit" : "Agent spend limit";
    case "owner":
      return "Your spend limit (all Agents)";
    case "connection":
      return `${whose}${connectionNames.get(scope.connectionId) ?? scope.connectionId} spend limit`;
    case "owner-connection":
      return `Your ${connectionNames.get(scope.connectionId) ?? scope.connectionId} spend limit (all Agents)`;
  }
}

function limitRow(
  limit: SpendLimitView,
  connectionNames: ReadonlyMap<string, string>,
  agentId: string | undefined,
): string[] {
  const money = (micros: number) => formatSpendAmount(micros, limit.unit);
  return [
    limitName(limit, connectionNames, agentId),
    money(limit.amountMicros),
    String(limit.extensions),
    money(limit.effectiveMicros),
    money(limit.spentMicros),
    money(limit.leftMicros),
    STATE_LABELS[limit.state],
  ];
}

function ceilingLine(ceiling: SpendCeilingView | null): string {
  if (ceiling === null) return "Spend ceiling: none.";
  return (
    `Spend ceiling (${CEILING_SOURCES[ceiling.source]}): ${formatSpendAmount(ceiling.spentMicros, "usd")} of ` +
    `${formatSpendAmount(ceiling.amountMicros, "usd")} today, ${STATE_LABELS[ceiling.state]}.`
  );
}

const BINDING_NAMES: Readonly<Record<SpendBindingKind, string>> = {
  agent: "the Agent spend limit",
  owner: "your spend limit (all Agents)",
  connection: "the Agent's limit on it",
  "owner-connection": "your limit for all Agents on it",
  ceiling: "the spend ceiling",
};

const PARENTS_BINDING_NAMES = {
  agent: "the parent's Agent spend limit",
  connection: "the parent's limit on it",
} as const;

function bindingName(
  status: SpendStatus,
  first: SpendStatus["binding"][number]["stopsFirst"],
  agentId: string | undefined,
): string {
  const limit = status.limits.find((l) => l.id === first.limitId);
  return limit !== undefined &&
    isParents(limit, agentId) &&
    (first.kind === "agent" || first.kind === "connection")
    ? PARENTS_BINDING_NAMES[first.kind]
    : BINDING_NAMES[first.kind];
}

function stopsFirstLines(
  status: SpendStatus,
  agentId: string | undefined,
): string[] {
  return status.binding.map(
    (binding) =>
      `Stops first on ${binding.connectionName ?? "all paid providers"}: ` +
      `${bindingName(status, binding.stopsFirst, agentId)}, ${formatSpendAmount(binding.leftMicros, binding.unit)} left.`,
  );
}

function renderStatus(
  status: SpendStatus,
  subject: string,
  connectionNames: ReadonlyMap<string, string>,
  agentId: string | undefined,
): string {
  const lines = [
    `${subject} on ${status.day} (UTC). The day resets at ${formatLocalResetTime(status.resetsAt)}.`,
    "",
  ];
  lines.push(
    status.spent.length === 0
      ? "Spend today: none."
      : `Spend today: ${status.spent
          .map(
            (total) =>
              `${formatSpendAmount(total.costMicros, total.unit)}` +
              (total.estimatedCalls > 0
                ? ` (${String(total.estimatedCalls)} estimated call${total.estimatedCalls === 1 ? "" : "s"})`
                : ""),
          )
          .join(", ")}.`,
    ceilingLine(status.ceiling),
    "",
  );
  if (status.limits.length === 0) {
    lines.push("No spend limit is set.", "", UNITS_NOTE);
    return `${lines.join("\n")}\n`;
  }
  return (
    lines.join("\n") +
    "\n" +
    renderTable([
      [
        "LIMIT",
        "AMOUNT",
        "CONTINUED",
        "TODAY'S LIMIT",
        "SPENT",
        "LEFT",
        "STATE",
      ],
      ...status.limits.map((limit) =>
        limitRow(limit, connectionNames, agentId),
      ),
    ]) +
    (status.binding.length > 0
      ? `\n${stopsFirstLines(status, agentId).join("\n")}\n`
      : "") +
    `\n${UNITS_NOTE}\n`
  );
}

async function connectionNamesOf(
  status: SpendStatus,
  trpc: TrpcClient,
): Promise<ReadonlyMap<string, string>> {
  if (!status.limits.some((limit) => "connectionId" in limit.scope)) {
    return new Map();
  }
  const named = status.binding.flatMap((b) =>
    b.connectionId !== null && b.connectionName !== null
      ? [[b.connectionId, b.connectionName] as const]
      : [],
  );
  const listed = await trpcCall(() => trpc.connections.list.query());
  return new Map([
    ...named,
    ...(listed.ok ? listed.value.map((c) => [c.id, c.name] as const) : []),
  ]);
}

export function buildStatusCommand(
  deps: TrpcCommandDeps & {
    createAgentService: (host: string) => AgentService;
  },
): Command {
  return new Command("status")
    .description(
      "Show today's spend that the platform measured, the spend limits and the spend ceiling, for one Agent or for you",
    )
    .argument("[agent]", "Agent Ref — name or 'agent-…' ID (optional)")
    .option("--me", "show your own limit and your ceiling (the default)")
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit raw JSON instead of the default view")
    .addHelpText(
      "after",
      "\nExamples:\n" +
        "  dam spend status --me\n" +
        "  dam spend status my-agent\n" +
        "  dam spend status my-agent --json\n",
    )
    .action(
      async (
        ref: string | undefined,
        opts: { me?: boolean; server?: string; json?: boolean },
      ) => {
        if (opts.me && ref !== undefined) {
          process.stderr.write("error: --me takes no agent\n");
          process.exit(EXIT_INVALID_INPUT);
        }
        const host = await resolveActiveHost(deps, opts.server);
        const agent =
          ref === undefined
            ? undefined
            : await resolveAgentOrExit(
                deps.createAgentService(host),
                ref,
                host,
              );
        const trpc = deps.buildTrpc(host);
        const result = await trpcCall(() =>
          trpc.spend.status.query(agent ? { agentId: agent.id } : undefined),
        );
        exitOnServiceError(result, host);
        if (opts.json) {
          return writeStdoutAndExit(
            `${JSON.stringify(result.value)}\n`,
            EXIT_SUCCESS,
          );
        }
        return writeStdoutAndExit(
          renderStatus(
            result.value,
            agent ? agent.name : "All your Agents",
            await connectionNamesOf(result.value, trpc),
            agent?.id,
          ),
          EXIT_SUCCESS,
        );
      },
    );
}
