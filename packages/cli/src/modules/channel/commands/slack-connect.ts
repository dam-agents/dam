import { Command } from "commander";
import {
  ChannelType,
  isSlackDirectMessageId,
  sharedChannels,
} from "api-server-api";
import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import { errorMessage } from "../../shared/error-message.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { describeChannelError } from "../domain/errors.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
  EXIT_SUCCESS,
} from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import {
  audienceOf,
  NO_GRANTS,
  type SharingService,
  sharingUnchecked,
  sharingWarning,
} from "../../sharing/index.js";

export function buildSlackConnectCommand(
  deps: TrpcCommandDeps & {
    createAgentService: (host: string) => AgentService;
    createSharingService: (host: string) => SharingService;
  },
): Command {
  return new Command("connect")
    .description("Bind a Slack channel to an Agent")
    .argument("<agent>", "Agent Ref — name or 'agent-…' ID")
    .requiredOption("--channel-id <id>", "Slack channel id (e.g. C0123ABCD)")
    .option(
      "--ambient",
      "ambient mode: the agent reads along and may chime in without being mentioned",
    )
    .option("--no-ambient", "turn ambient mode off")
    .option(
      "--history",
      "channel history: the agent may read the channel's older messages and threads",
    )
    .option("--no-history", "turn channel history off")
    .option(
      "--post-only",
      "post only: the agent may post and edit its posts there; nobody in the channel can talk to it, and it reads nothing",
    )
    .option(
      "--no-post-only",
      "turn post only off: people in the channel can talk to the agent",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the updated ChannelConfig[] as JSON")
    .addHelpText(
      "after",
      "\nYour Slack account must be linked, and you and the bot must both be in the channel.\n" +
        "\nExamples:\n" +
        "  dam channel slack connect my-agent --channel-id C0123ABCD\n" +
        "  dam channel slack connect my-agent --channel-id C0123ABCD --ambient\n" +
        "  dam channel slack connect my-agent --channel-id C0123ABCD --history\n" +
        "  dam channel slack connect my-agent --channel-id C0123ABCD --no-ambient\n" +
        "  dam channel slack connect my-agent --channel-id C0123ABCD --post-only\n" +
        "\nConnecting again changes only the modes you name; a mode you leave out keeps its setting.\n" +
        "Turning channel history on for a channel already connected needs you and the bot in it.\n" +
        "A post-only channel is never ambient and has no channel history.\n",
    )
    .action(
      async (
        ref: string,
        opts: {
          channelId: string;
          ambient?: boolean;
          history?: boolean;
          postOnly?: boolean;
          server?: string;
          json?: boolean;
        },
      ) => {
        const channelId = opts.channelId.trim();
        if (channelId.length === 0) {
          process.stderr.write("error: --channel-id must not be empty\n");
          process.exit(EXIT_INVALID_INPUT);
        }

        const host = await resolveActiveHost(deps, opts.server);

        const agent = await resolveAgentOrExit(
          deps.createAgentService(host),
          ref,
          host,
        );

        /* UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent is connected only to its owner's own DM with the app, so a channel is refused before any call, with where to talk to it and how it still posts. A DM is left to the server, which knows whose it is. */
        if (agent.restricted === true && !isSlackDirectMessageId(channelId)) {
          process.stderr.write(
            `error: ${agent.name} is a restricted agent: it talks only with you, in your own Slack DM with the app, so it is connected to no channel. ` +
              "Talk to it by running the bind command in that DM. To have it post in a channel the app is in, ask it there: you approve each post\n",
          );
          process.exit(EXIT_INVALID_INPUT);
        }

        const existing = agent.channels.find(
          (c) => c.type === ChannelType.Slack && c.slackChannelId === channelId,
        );
        const staysPostOnly =
          opts.postOnly === undefined && existing?.postOnly === true;
        if (
          (opts.postOnly === true || staysPostOnly) &&
          (opts.ambient === true || opts.history === true)
        ) {
          process.stderr.write(
            staysPostOnly
              ? "error: this channel is post-only for the agent, and a post-only channel reads nothing: pass --no-post-only with --ambient or --history to let people talk to the agent there\n"
              : "error: --post-only cannot be combined with --ambient or --history: a post-only channel reads nothing\n",
          );
          process.exit(EXIT_INVALID_INPUT);
        }

        const trpc = deps.buildTrpc(host);
        const available = await trpcCall(() => trpc.channels.available.query());
        exitOnServiceError(available, host);
        if (!available.value[ChannelType.Slack]) {
          process.stderr.write("error: Slack app token not configured\n");
          process.exit(EXIT_INVALID_INPUT);
        }

        const res = await trpcCall(
          async () =>
            (
              await trpc.agents.connectSlack.mutate({
                id: agent.id,
                slackChannelId: channelId,
                ...(opts.ambient !== undefined
                  ? { ambient: opts.ambient }
                  : {}),
                ...(opts.history !== undefined
                  ? { history: opts.history }
                  : {}),
                ...(opts.postOnly !== undefined
                  ? { postOnly: opts.postOnly }
                  : {}),
              })
            ).channels,
          (e, code) => {
            const message = errorMessage(e);
            if (code === "CONFLICT")
              return { kind: "channel-conflict", message };
            if (code === "PRECONDITION_FAILED")
              return { kind: "channel-precondition", message };
            if (code === "BAD_REQUEST")
              return { kind: "invalid-input", message };
            return undefined;
          },
        );
        exitOnServiceError(res, host, describeChannelError);

        const slackCh = res.value.find(
          (c) => c.type === ChannelType.Slack && c.slackChannelId === channelId,
        );
        if (opts.ambient === true && !slackCh?.ambient) {
          process.stderr.write(
            "error: this server does not support ambient mode — the channel is connected without it\n",
          );
          process.exit(EXIT_RUNTIME_FAILURE);
        }
        if (opts.history === true && !slackCh?.history) {
          process.stderr.write(
            "error: this server does not support channel history — the channel is connected without it\n",
          );
          process.exit(EXIT_RUNTIME_FAILURE);
        }
        if (opts.postOnly === true && !slackCh?.postOnly) {
          process.stderr.write(
            "error: this server does not support post-only channels — the channel is connected, and everyone in it can talk to the agent\n",
          );
          process.exit(EXIT_RUNTIME_FAILURE);
        }
        const modes = [
          ...(opts.postOnly !== undefined
            ? [`post only ${opts.postOnly ? "on" : "off"}`]
            : []),
          ...(opts.ambient !== undefined
            ? [`ambient ${opts.ambient ? "on" : "off"}`]
            : []),
          ...(opts.history !== undefined
            ? [`channel history ${opts.history ? "on" : "off"}`]
            : []),
        ];

        if (opts.json) {
          process.stdout.write(`${JSON.stringify(res.value)}\n`);
        } else {
          process.stdout.write(
            `✓ Slack channel ${channelId} connected to ${agent.name}${
              modes.length > 0 ? ` with ${modes.join(" and ")}` : ""
            }.\n`,
          );
          if (opts.ambient === true) {
            process.stderr.write(
              "note: the agent reads along in this channel and may chime in without being mentioned; ambient is per agent, so others connected here are unaffected\n",
            );
          }
          if (opts.history === true) {
            process.stderr.write(
              "note: from its next session the agent can read this channel's older messages and threads; what it reads lands in its sessions, which you can see\n",
            );
          }
          process.stderr.write(
            slackCh?.postOnly
              ? "note: the agent may post new messages in this channel and edit them; nobody there can talk to it, and it posts there only when its task names this channel\n"
              : "note: everyone in the channel drives this agent under its credentials; your Terms-of-Use acceptance covers every turn\n",
          );
        }
        const bound = res.value.filter(
          (c) => c.type === ChannelType.Slack && c.slackChannelId === channelId,
        );
        if (sharedChannels(bound, []).length > 0) {
          const sharing = deps.createSharingService(host);
          const [chats, held] = await Promise.all([
            sharing.telegramChats(agent.id),
            sharing.heldGrants(agent.id),
          ]);
          const failed = !chats.ok ? chats.error : !held.ok ? held.error : null;
          if (failed)
            process.stderr.write(sharingUnchecked(agent.name, failed.reason));
          const warning = sharingWarning(
            agent.name,
            audienceOf(
              { access: agent.access, channels: res.value },
              chats.ok ? chats.value : [],
            ),
            held.ok ? held.value : NO_GRANTS,
          );
          if (warning) process.stderr.write(warning);
        }
        process.exit(EXIT_SUCCESS);
      },
    );
}
