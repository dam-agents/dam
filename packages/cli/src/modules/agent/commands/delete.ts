import { Command } from "commander";
import type { CompatService, ConfigService } from "../../cli/index.js";
import type { AgentService } from "../services/agent-service.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { resolveAgentOrExit } from "./errors.js";
import { printServiceError } from "../../shared/trpc/print.js";
import { confirm, exitCancelled } from "../../shared/prompt.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
  EXIT_SUCCESS,
} from "../../shared/exit-codes.js";

export function buildDeleteCommand(deps: {
  compatService: CompatService;
  configService: ConfigService;
  createAgentService: (host: string) => AgentService;
}): Command {
  return new Command("delete")
    .description("Delete an Agent and all its persistent data")
    .argument("<ref>", "Agent Ref — name or 'agent-…' ID")
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("-y, --yes", "skip the confirmation prompt")
    .option(
      "--json",
      "emit { deleted, id, name } or { cancelled: true } as JSON",
    )
    .addHelpText(
      "after",
      "\nExamples:\n  dam agent delete my-agent\n  dam agent delete agent-3f9c2b7e41d08a65 --yes\n",
    )
    .action(
      async (
        ref: string,
        opts: { server?: string; yes?: boolean; json?: boolean },
      ) => {
        await runDelete(ref, opts, deps);
      },
    );
}

type DeleteDeps = Parameters<typeof buildDeleteCommand>[0];

async function runDelete(
  ref: string,
  opts: { server?: string; yes?: boolean; json?: boolean },
  deps: DeleteDeps,
): Promise<void> {
  const host = await resolveActiveHost(deps, opts.server);

  const svc = deps.createAgentService(host);
  const agent = await resolveAgentOrExit(svc, ref, host);

  if (!opts.yes) {
    if (!process.stdin.isTTY) {
      process.stderr.write(
        "error: delete requires confirmation; pass `--yes` or run interactively\n",
      );
      process.exit(EXIT_INVALID_INPUT);
    }
    const listed = await svc.list();
    const proceed = await confirm(
      deleteQuestion(
        agent,
        listed.ok
          ? listed.value.filter((other) => other.parentId === agent.id)
          : null,
      ),
    );
    if (!proceed) exitCancelled(opts);
  }

  const result = await svc.deleteAgent(agent.id);
  let alreadyGone = false;
  if (!result.ok) {
    if (result.error.kind === "not-found") {
      alreadyGone = true;
    } else {
      printServiceError(result.error, host);
      process.exit(EXIT_RUNTIME_FAILURE);
    }
  }

  if (opts.json) {
    process.stdout.write(
      `${JSON.stringify({
        deleted: true,
        id: agent.id,
        name: agent.name,
        alreadyGone,
      })}\n`,
    );
  } else if (alreadyGone) {
    process.stdout.write(
      `✓ Deleted agent "${agent.name}" (was already gone).\n`,
    );
  } else {
    process.stdout.write(`✓ Deleted agent "${agent.name}".\n`);
  }
  process.exit(EXIT_SUCCESS);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the question before an Agent is deleted. It
 * names the sub-agents that go with it, since deleting an Agent deletes its
 * sub-agents. When the list of Agents could not be read (null), it says that
 * any sub-agents go too, rather than naming none. A Restricted Agent's
 * artifacts go with it, so its question says so; an ordinary Agent's stay.
 */
export function deleteQuestion(
  agent: { name: string; restricted?: boolean },
  subAgents: readonly { name: string }[] | null,
): string {
  const lose = agent.restricted
    ? "This destroys all persistent data, the artifacts and their share links included, and cannot be undone."
    : "This destroys all persistent data and cannot be undone.";
  if (subAgents === null)
    return `Delete agent "${agent.name}" and any sub-agents it has? ${lose}`;
  if (subAgents.length === 0) return `Delete agent "${agent.name}"? ${lose}`;
  const names = subAgents.map((sub) => `"${sub.name}"`);
  const listed =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const which = names.length === 1 ? "its sub-agent" : "its sub-agents";
  return `Delete agent "${agent.name}" and ${which} ${listed}? ${lose}`;
}
