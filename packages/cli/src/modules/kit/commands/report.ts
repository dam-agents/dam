import { Command } from "commander";
import type { OnboardingStep } from "api-server-api";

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

type Opts = { server?: string; json?: boolean };

const ITSELF =
  "Run it as the agent itself: it acts on the agent whose key runs it, and on no other.";

function selfCommand(name: string, description: string): Command {
  return new Command(name)
    .description(`${description}. ${ITSELF}`)
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    );
}

async function call<T>(
  deps: TrpcCommandDeps,
  opts: Opts,
  fn: (trpc: TrpcClient) => Promise<T>,
): Promise<T> {
  const host = await resolveActiveHost(deps, opts.server);
  const result = await trpcCall(() => fn(deps.buildTrpc(host)));
  exitOnServiceError(result, host);
  return result.value;
}

/* UNIT_BOUNDARY_DESCRIPTION: the checklist as the person sees it, one line per step, ticked or not. */
export function renderChecklist(steps: readonly OnboardingStep[]): string {
  const done = steps.filter((s) => s.done).length;
  return [
    `Onboarding checklist: ${done}/${steps.length} done`,
    ...steps.map(
      (s) =>
        `${s.done ? "[x]" : "[ ]"} ${printable(s.id)}: ${printable(s.label)}`,
    ),
  ]
    .map((line) => `${line}\n`)
    .join("");
}

/* UNIT_BOUNDARY_DESCRIPTION: a checklist step written as `<id>=<label>`: the id is everything before the first "=", the label everything after it. */
export function parseStep(
  raw: string,
): { id: string; label: string } | undefined {
  const at = raw.indexOf("=");
  if (at <= 0 || at === raw.length - 1) return undefined;
  return { id: raw.slice(0, at), label: raw.slice(at + 1) };
}

function printSteps(steps: OnboardingStep[], opts: Opts): Promise<never> {
  return writeStdoutAndExit(
    opts.json ? `${JSON.stringify({ steps })}\n` : renderChecklist(steps),
    EXIT_SUCCESS,
  );
}

export function buildOnboardingChecklistCommand(
  deps: TrpcCommandDeps,
): Command {
  return selfCommand(
    "checklist",
    "Declare what this agent's onboarding needs from the person, one step each, so they watch its progress; run it again to add, rename or drop steps, and the steps you keep stay ticked",
  )
    .argument(
      "<step...>",
      "one step each as <id>=<label>: a short kebab-case id, and a label that reads as a to-do line for the person",
    )
    .option("--json", "emit { steps } as JSON")
    .addHelpText(
      "after",
      '\nExample:\n  dam kit onboarding checklist repo="Tell me which repository to watch" slack="Invite the bot to your channel"\n',
    )
    .action(async (raw: string[], opts: Opts) => {
      const steps = raw.map(parseStep);
      const bad = raw.find((_, i) => steps[i] === undefined);
      if (bad !== undefined) {
        process.stderr.write(
          `invalid step "${printable(bad)}": write each as <id>=<label>\n`,
        );
        process.exit(EXIT_INVALID_INPUT);
      }
      const kept = await call(deps, opts, (trpc) =>
        trpc.starterKits.setOnboardingChecklist.mutate({
          steps: steps as { id: string; label: string }[],
        }),
      );
      return printSteps(kept, opts);
    });
}

export function buildOnboardingTickCommand(deps: TrpcCommandDeps): Command {
  return selfCommand(
    "tick",
    "Tick one step of this agent's onboarding checklist, the moment the person has supplied or done it",
  )
    .argument("<id>", "the step's id")
    .option("--json", "emit { steps } as JSON")
    .action(async (id: string, opts: Opts) => {
      const steps = await call(deps, opts, (trpc) =>
        trpc.starterKits.completeOnboardingStep.mutate({ id }),
      );
      return printSteps(steps, opts);
    });
}

export function buildOnboardingCompleteCommand(deps: TrpcCommandDeps): Command {
  return selfCommand(
    "complete",
    "Mark this agent's onboarding complete, once every value its kit needs is collected and written where it belongs; until then the platform holds every schedule of the agent",
  ).action(async (opts: Opts) => {
    await call(deps, opts, (trpc) =>
      trpc.starterKits.completeOnboarding.mutate(),
    );
    return writeStdoutAndExit(
      "Onboarding marked complete. Schedules on this agent are now live.\n",
      EXIT_SUCCESS,
    );
  });
}

export function buildReportUpdateCommand(deps: TrpcCommandDeps): Command {
  return selfCommand(
    "report-update",
    "Report this agent's Kit Update done: its checkout holds the commit the update targets and nothing is left to ask the person, even when they declined every change",
  )
    .argument("<commit>", "the full commit the update targets")
    .action(async (commit: string, opts: Opts) => {
      await call(deps, opts, (trpc) =>
        trpc.starterKits.reportUpdated.mutate({ commit }),
      );
      return writeStdoutAndExit(
        `Kit update to ${printable(commit)} recorded.\n`,
        EXIT_SUCCESS,
      );
    });
}

export function buildCancelUpdateCommand(deps: TrpcCommandDeps): Command {
  return selfCommand(
    "cancel-update",
    "Cancel this agent's Kit Update when the person wants to stop without finishing it; the agent stays on the commit it was on",
  ).action(async (opts: Opts) => {
    await call(deps, opts, (trpc) => trpc.starterKits.cancelUpdate.mutate());
    return writeStdoutAndExit("Kit update cancelled.\n", EXIT_SUCCESS);
  });
}
