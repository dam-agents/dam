import { readFileSync } from "node:fs";
import { Command } from "commander";
import type { CaseStudyEdition, CaseStudyEditionSummary } from "api-server-api";

import type { AgentService } from "../../agent/index.js";
import {
  AGENT_OPTION,
  agentIdOrCallingAgentOrExit,
} from "../../agent/commands/calling-agent.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { printable } from "../../shared/printable.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";

interface CaseStudyDeps extends TrpcCommandDeps {
  createAgentService: (host: string) => AgentService;
}

interface Deps extends CaseStudyDeps {
  readContent?: (path: string) => string;
}

type Opts = { server?: string; json?: boolean; agent?: string };

const SERVER = [
  "--server <url>",
  "override the configured server URL for this call",
] as const;

async function call<T>(
  deps: CaseStudyDeps,
  opts: Opts,
  fn: (trpc: TrpcClient, agentId: string) => Promise<T>,
): Promise<T> {
  const host = await resolveActiveHost(deps, opts.server);
  const agentId = await agentIdOrCallingAgentOrExit(
    deps.createAgentService,
    host,
    opts.agent,
    "name the agent whose case study this is with --agent <agent>",
  );
  const result = await trpcCall(() => fn(deps.buildTrpc(host), agentId));
  exitOnServiceError(result, host);
  return result.value;
}

function heading(e: CaseStudyEditionSummary): string {
  return `${e.id}  agent ${e.agentId}  week of ${e.editionWeekStart}  ${e.status}  ${e.windowStart}..${e.windowEnd}  ${String(e.contentChars)} chars`;
}

function renderEdition(e: CaseStudyEdition): string {
  return `${printable(heading(e))}\n\n${printable(e.content, { lines: true })}\n`;
}

export function buildSubmitCommand(deps: Deps): Command {
  const readContent =
    deps.readContent ??
    ((path: string) => readFileSync(path === "-" ? 0 : path, "utf8"));
  return new Command("submit")
    .description(
      `Submit an agent's case study edition of this week. It lands pending: only the agent's owner sees it, and nothing reaches anyone else unless the owner releases it. One edition per agent per week (weeks start Monday, UTC): submitting again the same week replaces it. Use only when the agent-case-study skill says so, with content sanitized as it says.`,
    )
    .requiredOption(
      "--window-start <date>",
      "first day the edition covers, YYYY-MM-DD",
    )
    .requiredOption(
      "--window-end <date>",
      "last day the edition covers, YYYY-MM-DD",
    )
    .option(
      "--file <path>",
      "read the edition's Markdown from a file ('-' = stdin)",
      "-",
    )
    .option(
      "--artifact <id>",
      "the artifact that holds the edition, which the owner edits before releasing it",
    )
    .option(...AGENT_OPTION)
    .option(...SERVER)
    .option("--json", "emit { id, editionWeekStart, status } as JSON")
    .action(
      async (
        opts: Opts & {
          windowStart: string;
          windowEnd: string;
          file: string;
          artifact?: string;
        },
      ) => {
        let content: string;
        try {
          content = readContent(opts.file);
        } catch (e) {
          process.stderr.write(
            `could not read the edition from '${printable(opts.file)}': ${e instanceof Error ? e.message : String(e)}\n`,
          );
          process.exit(EXIT_INVALID_INPUT);
        }
        const receipt = await call(deps, opts, (trpc, agentId) =>
          trpc.caseStudies.submit.mutate({
            agentId,
            content,
            window_start: opts.windowStart,
            window_end: opts.windowEnd,
            ...(opts.artifact === undefined
              ? {}
              : { artifact_id: opts.artifact }),
          }),
        );
        if (opts.json)
          return writeStdoutAndExit(
            `${JSON.stringify(receipt)}\n`,
            EXIT_SUCCESS,
          );
        return writeStdoutAndExit(
          `Submitted edition ${printable(receipt.id)} for the week of ${receipt.editionWeekStart}: pending until the owner releases it.\n`,
          EXIT_SUCCESS,
        );
      },
    );
}

export function buildBaselineCommand(deps: CaseStudyDeps): Command {
  return new Command("baseline")
    .description(
      `Show an agent's last case study edition before this week: the owner's edited draft while it is pending, the released text once released. Use only when the agent-case-study skill says so, as the baseline of what changed, never as a source of new claims.`,
    )
    .option(...AGENT_OPTION)
    .option(...SERVER)
    .option(
      "--json",
      "emit { edition } as JSON, edition null when there is none",
    )
    .action(async (opts: Opts) => {
      const { edition } = await call(deps, opts, (trpc, agentId) =>
        trpc.caseStudies.baseline.query({ agentId }),
      );
      if (opts.json)
        return writeStdoutAndExit(
          `${JSON.stringify({ edition })}\n`,
          EXIT_SUCCESS,
        );
      return writeStdoutAndExit(
        edition === null
          ? "No edition before this week.\n"
          : renderEdition(edition),
        EXIT_SUCCESS,
      );
    });
}

export function buildReleasedCommand(deps: CaseStudyDeps): Command {
  return new Command("released")
    .description(
      `List the case study editions released across this install, without their text, or show one with its text. Only through an agent whose owner carries the platform's inspector role; pending, hidden and deleted editions are never shown.`,
    )
    .argument("[id]", "show this released edition, with its text")
    .option(
      "--since <date-time>",
      "only editions updated at or after this ISO date-time",
    )
    .option(
      "--week-of <date>",
      "only editions of the week holding this date, YYYY-MM-DD",
    )
    .option("--submitted-by <agent-id>", "only editions this agent submitted")
    .option(...AGENT_OPTION)
    .option(...SERVER)
    .option("--json", "emit { editions } as JSON, or { edition } with an id")
    .action(
      async (
        id: string | undefined,
        opts: Opts & { since?: string; weekOf?: string; submittedBy?: string },
      ) => {
        if (id !== undefined) {
          const { edition } = await call(deps, opts, (trpc, agentId) =>
            trpc.caseStudies.releasedEdition.query({ agentId, id }),
          );
          return writeStdoutAndExit(
            opts.json
              ? `${JSON.stringify({ edition })}\n`
              : renderEdition(edition),
            EXIT_SUCCESS,
          );
        }
        const { editions } = await call(deps, opts, (trpc, agentId) =>
          trpc.caseStudies.released.query({
            agentId,
            ...(opts.since === undefined ? {} : { since: opts.since }),
            ...(opts.weekOf === undefined ? {} : { week_of: opts.weekOf }),
            ...(opts.submittedBy === undefined
              ? {}
              : { agent_id: opts.submittedBy }),
          }),
        );
        if (opts.json)
          return writeStdoutAndExit(
            `${JSON.stringify({ editions })}\n`,
            EXIT_SUCCESS,
          );
        return writeStdoutAndExit(
          editions.length === 0
            ? "No released editions.\n"
            : editions.map((e) => `${printable(heading(e))}\n`).join(""),
          EXIT_SUCCESS,
        );
      },
    );
}
