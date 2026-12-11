import { readFileSync } from "node:fs";
import { Command } from "commander";
import {
  checkChatForm,
  MAX_CHAT_FORM_CHECKS,
  type ChatFormCheck,
} from "api-server-api/chat-forms";

import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
  EXIT_SUCCESS,
} from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { printable } from "../../shared/printable.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";

interface Deps extends TrpcCommandDeps {
  createAgentService: (host: string) => AgentService;
  readReply?: (path: string) => string;
}

type Opts = {
  attempt: string;
  file: string;
  server?: string;
  json?: boolean;
};

const MAX_REPLY_CHARS = 200_000;

export const PLAIN_TEXT =
  "Do not send this form. Ask the user in plain text instead, without an <a2ui-json> block.";

export const FORMS_OFF =
  "Chat forms are off for this agent. Ask the user in plain text, without an <a2ui-json> block.";

/* UNIT_BOUNDARY_DESCRIPTION: what to do after a check: nothing when the form passes, fix and check again with the next attempt, or, after the last attempt, ask in plain text. */
export function nextStep(check: ChatFormCheck, attempt: number): string | null {
  if (check.ok) return null;
  return attempt >= MAX_CHAT_FORM_CHECKS
    ? PLAIN_TEXT
    : `Fix every problem, then check again with --attempt ${String(attempt + 1)}.`;
}

function render(check: ChatFormCheck, next: string | null): string {
  if (check.ok) return "ok: the web chat renders this form.\n";
  return [
    `${String(check.problems.length)} problem(s):`,
    ...check.problems.map(
      (p) => `- ${printable(p.code)}: ${printable(p.message)}`,
    ),
    ...(next ? [next] : []),
  ]
    .map((line) => `${line}\n`)
    .join("");
}

export function buildCheckCommand(deps: Deps): Command {
  const readReply =
    deps.readReply ??
    ((path: string) => readFileSync(path === "-" ? 0 : path, "utf8"));
  return new Command("check")
    .description(
      `Check a reply holding an A2UI chat form the way the agent's web chat renders it, before you send it. Optional: the platform checks every reply with an <a2ui-json> block when the turn ends and sends a failing one back. Reports the problems the chat would report, the agent's chat form preferences included. Fix every problem and check again; if attempt ${String(MAX_CHAT_FORM_CHECKS)} fails, do not send the form: ask in plain text.`,
    )
    .argument("<agent>", "Agent Ref — name or 'agent-…' ID, whose chat it is")
    .option(
      "--file <path>",
      "read the reply, with its <a2ui-json> blocks, from a file ('-' = stdin)",
      "-",
    )
    .option(
      "--attempt <n>",
      `1 for the first check of a form, one more after each failed check; at most ${String(MAX_CHAT_FORM_CHECKS)}`,
      "1",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit { ok, surfaces, problems, next } as JSON")
    .addHelpText(
      "after",
      '\nExamples:\n  dam chat-form check "$PLATFORM_AGENT_ID" --file reply.md\n  dam chat-form check "$PLATFORM_AGENT_ID" --attempt 2 < reply.md\n',
    )
    .action(async (ref: string, opts: Opts) => {
      const attempt = Number(opts.attempt);
      if (!Number.isInteger(attempt) || attempt < 1) {
        process.stderr.write("--attempt must be a whole number from 1\n");
        process.exit(EXIT_INVALID_INPUT);
      }
      if (attempt > MAX_CHAT_FORM_CHECKS) {
        process.stderr.write(
          `At most ${String(MAX_CHAT_FORM_CHECKS)} checks per form. ${PLAIN_TEXT}\n`,
        );
        process.exit(EXIT_INVALID_INPUT);
      }
      let reply: string;
      try {
        reply = readReply(opts.file);
      } catch (e) {
        process.stderr.write(
          `could not read the reply from '${printable(opts.file)}': ${e instanceof Error ? e.message : String(e)}\n`,
        );
        process.exit(EXIT_INVALID_INPUT);
      }
      if (reply.trim() === "" || reply.length > MAX_REPLY_CHARS) {
        process.stderr.write(
          `the reply must hold 1 to ${String(MAX_REPLY_CHARS)} characters\n`,
        );
        process.exit(EXIT_INVALID_INPUT);
      }
      const host = await resolveActiveHost(deps, opts.server);
      const agent = await resolveAgentOrExit(
        deps.createAgentService(host),
        ref,
        host,
      );
      const preferences = await trpcCall(() =>
        deps.buildTrpc(host).chatForms.preferences.query({ agentId: agent.id }),
      );
      exitOnServiceError(preferences, host);
      if (preferences.value.forms === "off") {
        process.stderr.write(`${FORMS_OFF}\n`);
        process.exit(EXIT_RUNTIME_FAILURE);
      }
      const check = checkChatForm(reply, preferences.value);
      const next = nextStep(check, attempt);
      const exitCode = check.ok ? EXIT_SUCCESS : EXIT_RUNTIME_FAILURE;
      if (opts.json)
        return writeStdoutAndExit(
          `${JSON.stringify({ ...check, ...(next ? { next } : {}) })}\n`,
          exitCode,
        );
      return writeStdoutAndExit(render(check, next), exitCode);
    });
}
