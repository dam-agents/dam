import { Command } from "commander";
import type { Skill } from "api-server-api";
import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import { errorMessage } from "../../shared/error-message.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import {
  printServiceError,
  exitOnServiceError,
} from "../../shared/trpc/print.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";
import {
  EXIT_AGENT_NOT_REACHABLE,
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
  EXIT_SUCCESS,
} from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { renderFittedTable } from "../../shared/render-table.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import {
  mapWakeError,
  type AgentNotReachableError,
  type PrivateSourceNeedsAgentError,
  type SourceNeedsConnectionError,
} from "../domain/errors.js";
import { resolveSourceRef } from "../domain/source-ref.js";
import { type AnnotatedSkill, statusFor } from "../domain/skill-status.js";

const byName = (a: Skill, b: Skill): number => a.name.localeCompare(b.name);

export function scanCatalog(
  trpc: TrpcClient,
  sourceId: string,
  agentId?: string,
) {
  return trpcCall(
    () => trpc.skills.list.query({ sourceId, agentId }),
    (
      e,
      code,
    ):
      | AgentNotReachableError
      | PrivateSourceNeedsAgentError
      | SourceNeedsConnectionError
      | undefined => {
      if (agentId === undefined) {
        return code === "PRECONDITION_FAILED"
          ? { kind: "private-source-needs-agent" }
          : undefined;
      }
      const cta = (e instanceof Error ? e.message : "").match(
        /platform-cta:(\S+)/,
      )?.[1];
      if (cta !== undefined) {
        const message = (e as Error).message
          .replace(/\nplatform-cta:\S+/, "")
          .trim();
        return { kind: "source-needs-connection", message, cta };
      }
      if (code === "FORBIDDEN") {
        return {
          kind: "source-needs-connection",
          message: errorMessage(e),
        };
      }
      return mapWakeError(e, code);
    },
  );
}

export function buildCatalogCommand(
  deps: TrpcCommandDeps & {
    createAgentService: (host: string) => AgentService;
  },
): Command {
  return new Command("catalog")
    .description(
      "Scan a skill source's available skills; with --agent, annotate each skill's install status",
    )
    .argument("<source>", "source id or git URL (from `dam skill source list`)")
    .option(
      "--agent <ref>",
      "Agent Ref — annotate each skill not-installed / installed / update-available, and scan private sources through the Agent's runtime",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit raw JSON instead of the default table")
    .addHelpText(
      "after",
      "\nExamples:\n" +
        "  dam skill catalog skl-src-abc123\n" +
        "  dam skill catalog skl-src-abc123 --agent my-agent\n" +
        "  dam skill catalog https://github.com/acme/skills --agent my-agent --json\n",
    )
    .action(
      async (
        ref: string,
        opts: { agent?: string; server?: string; json?: boolean },
      ) => {
        const host = await resolveActiveHost(deps, opts.server);

        let agentId: string | undefined;
        if (opts.agent !== undefined) {
          const agent = await resolveAgentOrExit(
            deps.createAgentService(host),
            opts.agent,
            host,
          );
          agentId = agent.id;
        }

        const trpc = deps.buildTrpc(host);

        const sourcesRes = await trpcCall(() =>
          trpc.skills.sources.list.query(agentId ? { agentId } : undefined),
        );
        exitOnServiceError(sourcesRes, host);
        const source = resolveSourceRef(sourcesRes.value, ref);
        if (!source) {
          process.stderr.write(
            `error: no registered skill source with id or url '${ref}'\n`,
          );
          process.stderr.write(
            "hint: run `dam skill source list` to see registered sources\n",
          );
          process.exit(EXIT_INVALID_INPUT);
        }

        const [catalogRes, installedRes] = await Promise.all([
          scanCatalog(trpc, source.id, agentId),
          agentId !== undefined
            ? trpcCall(
                async () =>
                  (await trpc.skills.state.query({ agentId })).installed,
              )
            : Promise.resolve(null),
        ]);

        if (!catalogRes.ok) {
          const e = catalogRes.error;
          if (e.kind === "agent-not-reachable") {
            process.stderr.write(`error: ${e.reason}\n`);
            process.exit(EXIT_AGENT_NOT_REACHABLE);
          }
          if (e.kind === "private-source-needs-agent") {
            process.stderr.write(
              `error: source '${ref}' is private or non-GitHub; pass --agent <ref> to scan it through a running agent\n`,
            );
            process.exit(EXIT_INVALID_INPUT);
          }
          if (e.kind === "source-needs-connection") {
            process.stderr.write(`error: ${e.message}\n`);
            if (e.cta)
              process.stderr.write(`hint: connect the source — ${e.cta}\n`);
            process.exit(EXIT_INVALID_INPUT);
          }
          printServiceError(e, host);
          process.exit(EXIT_RUNTIME_FAILURE);
        }
        if (installedRes !== null && !installedRes.ok) {
          printServiceError(installedRes.error, host);
          process.exit(EXIT_RUNTIME_FAILURE);
        }

        const installed =
          installedRes !== null ? installedRes.value : undefined;

        if (installed === undefined) {
          if (opts.json) {
            return writeStdoutAndExit(
              `${JSON.stringify(catalogRes.value)}\n`,
              EXIT_SUCCESS,
            );
          }
          const sorted = [...catalogRes.value].sort(byName);
          return writeStdoutAndExit(
            renderFittedTable(
              ["NAME", "DESCRIPTION"],
              sorted.map((s) => [s.name, s.description]),
            ),
            EXIT_SUCCESS,
          );
        }

        const annotated: AnnotatedSkill[] = catalogRes.value.map((s) => ({
          ...s,
          status: statusFor(s, installed),
        }));
        if (opts.json) {
          return writeStdoutAndExit(
            `${JSON.stringify(annotated)}\n`,
            EXIT_SUCCESS,
          );
        }
        const sorted = [...annotated].sort(byName);
        return writeStdoutAndExit(
          renderFittedTable(
            ["NAME", "STATUS", "DESCRIPTION"],
            sorted.map((s) => [s.name, s.status, s.description]),
          ),
          EXIT_SUCCESS,
        );
      },
    );
}
