import { Command, Option } from "commander";
import type { ApprovalListOptions, ApprovalStatus } from "api-server-api";
import { describeApprovalPayload } from "api-server-api";
import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { renderFittedTable } from "../../shared/render-table.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";

type StatusFlag = ApprovalStatus | "all";

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

function formatRelative(iso: string, now: Date): string {
  const diffMs = Date.parse(iso) - now.getTime();
  const abs = Math.abs(diffMs);
  const value =
    abs >= DAY_MS
      ? `${Math.floor(abs / DAY_MS)}d`
      : abs >= HOUR_MS
        ? `${Math.floor(abs / HOUR_MS)}h`
        : `${Math.max(1, Math.floor(abs / MINUTE_MS))}m`;
  return diffMs >= 0 ? `in ${value}` : `${value} ago`;
}

export function buildListCommand(
  deps: TrpcCommandDeps & {
    createAgentService: (host: string) => AgentService;
  },
): Command {
  return new Command("list")
    .description(
      "List the HITL approval inbox — requests your Agents are waiting on",
    )
    .argument(
      "[agent]",
      "Agent Ref — name or 'agent-…' ID; omit for all your Agents",
    )
    .addOption(
      new Option(
        "--status <status>",
        "filter by status; 'all' includes resolved and expired",
      )
        .choices(["pending", "resolved", "expired", "all"])
        .default("pending"),
    )
    .option("--limit <n>", "maximum rows (1–500)")
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit raw JSON instead of the default table")
    .addHelpText(
      "after",
      "\nExamples:\n" +
        "  dam approval list\n" +
        "  dam approval list my-agent --status all\n" +
        "\n`dam network` manages the standing rules (pre-approvals that stop a prompt\nfrom appearing); `dam approval` actions the prompts that did appear.\n",
    )
    .action(
      async (
        ref: string | undefined,
        opts: {
          status: StatusFlag;
          limit?: string;
          server?: string;
          json?: boolean;
        },
      ) => {
        let limit: number | undefined;
        if (opts.limit !== undefined) {
          const n = Number(opts.limit);
          if (!Number.isInteger(n) || n <= 0 || n > 500) {
            process.stderr.write(
              `error: invalid \`--limit\` value \`${opts.limit}\`; expected integer between 1 and 500\n`,
            );
            process.exit(EXIT_INVALID_INPUT);
          }
          limit = n;
        }

        const host = await resolveActiveHost(deps, opts.server);

        const listOpts: ApprovalListOptions = {
          ...(opts.status === "all" ? {} : { status: opts.status }),
          ...(limit === undefined ? {} : { limit }),
        };

        const trpc = deps.buildTrpc(host);
        let result;
        if (ref === undefined) {
          result = await trpcCall(() =>
            trpc.approvals.listForOwner.query(listOpts),
          );
        } else {
          const agent = await resolveAgentOrExit(
            deps.createAgentService(host),
            ref,
            host,
          );
          result = await trpcCall(() =>
            trpc.approvals.listForInstance.query({
              agentId: agent.id,
              ...listOpts,
            }),
          );
        }
        exitOnServiceError(result, host);

        if (opts.json) {
          return writeStdoutAndExit(
            `${JSON.stringify(result.value)}\n`,
            EXIT_SUCCESS,
          );
        }

        if (result.value.length === 0) {
          process.stderr.write(
            opts.status === "pending"
              ? "No pending approvals. Use --status all to include resolved and expired.\n"
              : `No ${opts.status === "all" ? "" : `${opts.status} `}approvals.\n`,
          );
          process.exit(EXIT_SUCCESS);
        }

        const now = new Date();
        return writeStdoutAndExit(
          renderFittedTable(
            ["ID", "TYPE", "AGENT", "REQUEST", "STATUS", "EXPIRES"],
            result.value.map((row) => {
              const { title, subtitle } = describeApprovalPayload(row.payload);
              return [
                row.id,
                row.type,
                row.agentId,
                title +
                  (subtitle ? ` ${subtitle}` : "") +
                  ("parentAgentId" in row.payload && row.payload.parentAgentId
                    ? ` · also for its parent ${row.payload.parentAgentId}`
                    : ""),
                row.status,
                row.status === "pending"
                  ? formatRelative(row.expiresAt, now)
                  : "—",
              ];
            }),
            3,
          ),
          EXIT_SUCCESS,
        );
      },
    );
}
