import { Command } from "commander";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { EXIT_INVALID_INPUT } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { asAsked, durableOrOnce, printOutcomeAndExit } from "./outcome.js";

export function buildApproveCommand(deps: TrpcCommandDeps): Command {
  return new Command("approve")
    .description("Approve a pending request from the inbox")
    .argument("<id>", "approval id (copy from `dam approval list`)")
    .option(
      "--once",
      "allow only this held call — the same request shape re-prompts next time",
    )
    .option(
      "--entire-host",
      "allow the entire host (any method, any path); network requests only",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the raw action outcome as JSON")
    .addHelpText(
      "after",
      "\nBare `approve` is durable: for a network (ext_authz) request it writes a\npermanent allow rule — egress to that host/method/path stays open and the rule\nappears in `dam network list <agent>`. Use --once to allow only the held call.\nTool-call (acp_native) approvals never write an egress rule; the harness owns\nits own permission persistence, and --entire-host falls back to the durable approve.\nOn a spend-limit question (spend_limit), every form of approve continues: it adds\none more limit amount for today and writes no rule.\nOn a rule an agent proposed (egress_proposal), approve writes that rule and\n--entire-host a host-wide rule instead; --once does not apply.\nOn a held web search (web_search), approve writes the agent's web search rule,\nso every later search goes ahead without asking; --entire-host does not apply.\nA search whose query looks like it holds personal data or a secret is allowed\nthis once only, and no rule is written.\nOn a held MCP tool call (mcp_tool_call), approve allows only this call, with or\nwithout --once; --entire-host does not apply.\nOn a Slack post outside the agent's connected conversations (slack_post), approve\nposts that one message as the agent, with or without --once.\nA request that says `also for its parent` is for something the sub-agent's parent\nis not allowed either: approve allows it for both.\n",
    )
    .action(
      async (
        id: string,
        opts: {
          once?: boolean;
          entireHost?: boolean;
          server?: string;
          json?: boolean;
        },
      ) => {
        if (opts.once && opts.entireHost) {
          process.stderr.write(
            "error: --once and --entire-host are mutually exclusive\n",
          );
          process.exit(EXIT_INVALID_INPUT);
        }

        const host = await resolveActiveHost(deps, opts.server);

        const trpc = deps.buildTrpc(host);
        const { result, answeredOnce } = await (opts.once
          ? asAsked(trpcCall(() => trpc.approvals.approveOnce.mutate({ id })))
          : opts.entireHost
            ? asAsked(trpcCall(() => trpc.approvals.approveHost.mutate({ id })))
            : durableOrOnce(
                () =>
                  trpcCall(() =>
                    trpc.approvals.approvePermanent.mutate({ id }),
                  ),
                () => trpcCall(() => trpc.approvals.approveOnce.mutate({ id })),
              ));
        exitOnServiceError(result, host);

        printOutcomeAndExit(
          result.value,
          { ...opts, once: opts.once === true || answeredOnce },
          {
            pastTense: "Approved",
            onceLine:
              "Approved this call only — the same request shape will re-prompt next time.",
            slackPostLine:
              "Approved — the message was posted once, as the agent.",
            spendLimitLine:
              "Continued — the spend limit is raised by its daily amount for today, so the agent's model calls work again.",
            webSearchRuleLine:
              "every later web search of the agent goes ahead without asking.",
            expiredEffect: "the next request of this shape passes.",
          },
        );
      },
    );
}
