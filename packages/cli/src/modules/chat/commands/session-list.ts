import { Command } from "commander";
import { callingSession } from "../../shared/calling-session.js";
import { renderTable } from "../../shared/render-table.js";
import type { ChatService } from "../services/chat-service.js";
import { describeChatError } from "./chat.js";

/* UNIT_BOUNDARY_DESCRIPTION: `dam session list` lists an Agent's sessions, oldest first, with whether a turn runs in each. The Session the command runs in, when its harness names it, is marked: `*` in the table, `current: true` in JSON. */
export function buildSessionListCommand(deps: {
  chatService: ChatService;
  env?: () => NodeJS.ProcessEnv;
}): Command {
  return new Command("list")
    .description("List sessions for an Agent")
    .argument("<agent>", "agent name or ID")
    .option("--running", "only sessions with a turn running right now")
    .option("--server <url>", "override the configured server URL")
    .option("--json", "emit raw JSON instead of the default table")
    .action(
      async (
        agentRef: string,
        opts: { server?: string; json?: boolean; running?: boolean },
      ) => {
        const result = await deps.chatService.listSessions({
          agentRef,
          serverFlag: opts.server,
        });
        if (!result.ok) {
          const { stderr, exitCode } = describeChatError(result.error, {
            serverOverride: opts.server !== undefined,
          });
          if (stderr) process.stderr.write(stderr);
          process.exit(exitCode);
        }

        const current = callingSession(
          (deps.env ?? (() => process.env))(),
        )?.sessionId;
        const listed = result.value
          .filter((s) => !opts.running || s.running === true)
          .map((s) =>
            s.sessionId === current ? { ...s, current: true as const } : s,
          );

        if (opts.json) {
          process.stdout.write(`${JSON.stringify(listed)}\n`);
          return;
        }

        if (listed.length === 0) {
          process.stderr.write("No sessions.\n");
          return;
        }

        const sorted = [...listed].sort((a, b) =>
          a.createdAt.localeCompare(b.createdAt),
        );
        const marked = sorted.some((s) => s.sessionId === current);
        const rows = [
          ["SESSION ID", "MODE", "TYPE", "RUNNING", "CREATED", "TITLE"],
          ...sorted.map((s) => [
            s.sessionId,
            s.mode,
            s.type,
            s.running ? "yes" : "",
            s.createdAt,
            s.title ?? "",
          ]),
        ].map((row, i) =>
          marked
            ? [i > 0 && sorted[i - 1]!.sessionId === current ? "*" : "", ...row]
            : row,
        );
        process.stdout.write(renderTable(rows));
      },
    );
}
