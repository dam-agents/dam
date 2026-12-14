import { Command, Option } from "commander";
import { toolApprovalSchema, type ToolApproval } from "agent-runtime-api";
import {
  agentUpdateInputSchema,
  type ConnectionView,
  type DefaultKind,
  type SessionDefaultsView,
  type SessionPair,
} from "api-server-api";
import { resolveConnectionRef } from "../../connection/domain/connection-ref.js";
import type { AgentService } from "../services/agent-service.js";
import { readAgentModels } from "../services/agent-models-service.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import {
  exitOnServiceError,
  printServiceError,
} from "../../shared/trpc/print.js";
import { parseSettingFlags } from "../../shared/setting-flags.js";
import { parseOrExit } from "../../shared/parse-or-exit.js";
import {
  EXIT_AGENT_NOT_RESOLVED,
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
  EXIT_SUCCESS,
} from "../../shared/exit-codes.js";
import { renderAvatar } from "../domain/agent-avatar.js";
import type { AgentView } from "../domain/agent-view.js";
import { resolveAgentOrExit } from "./errors.js";
import {
  addAvatarOptions,
  avatarFromFlagsOrExit,
  type AvatarOpts,
} from "./avatar-flags.js";
import {
  isModelProvider,
  modelEntries,
  renderEntries,
} from "../domain/agent-models.js";
import {
  moveDefaultsOffRevoked,
  type DefaultMove,
} from "../services/default-moves.js";

const collect = (v: string, acc: string[]): string[] => [...acc, v];

interface UpdateOpts extends AvatarOpts {
  name?: string;
  provider: string[];
  removeProvider: string[];
  harness?: string;
  model?: string;
  profile?: string;
  setting: string[];
  settingsDefault?: boolean;
  kind: DefaultKind;
  sameAsChat?: boolean;
  toolApproval?: ToolApproval | typeof TOOL_APPROVAL_UNSET;
  server?: string;
  json?: boolean;
}

const TOOL_APPROVAL_UNSET = "default";

function invalid(message: string): never {
  process.stderr.write(`error: ${message}\n`);
  return process.exit(EXIT_INVALID_INPUT);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the flags change only what they name. A new
 * model on the same harness keeps the default's settings, and a new harness
 * starts without them, since settings belong to one harness; the server
 * refuses a pair it cannot run and says why.
 */
export function nextDefault(
  current: SessionPair | null,
  fallbackHarness: string | null,
  opts: Pick<UpdateOpts, "harness" | "model" | "settingsDefault">,
  settings: Record<string, string> | undefined,
): SessionPair | null {
  const harness = opts.harness ?? current?.harness ?? fallbackHarness;
  if (harness === null) return null;
  const sameHarness = current?.harness === harness;
  const model = opts.model ?? (sameHarness ? current.model : null);
  const kept = opts.settingsDefault
    ? undefined
    : (settings ?? (sameHarness ? current.settings : undefined));
  return {
    harness,
    provider: null,
    model,
    ...(kept && Object.keys(kept).length > 0 && { settings: kept }),
  };
}

export function buildUpdateCommand(
  deps: TrpcCommandDeps & {
    createAgentService: (host: string) => AgentService;
  },
): Command {
  const cmd = new Command("update")
    .description(
      "Change an Agent's name and avatar, which model providers it may use, and the harness and model its sessions start on",
    )
    .argument("<ref>", "Agent Ref — name or 'agent-…' ID")
    .option(
      "--name <name>",
      "rename the agent (not `agent-` plus 16 hex characters, the shape of an ID)",
    );
  return addAvatarOptions(cmd, "show")
    .option(
      "--provider <id-or-name>",
      "grant a model-provider connection to the agent (repeatable)",
      collect,
      [] as string[],
    )
    .option(
      "--remove-provider <id-or-name>",
      "take a model-provider connection away from the agent (repeatable)",
      collect,
      [] as string[],
    )
    .option(
      "--profile <name-or-id>",
      "run the chat default on one of your profiles, by name or id",
    )
    .option(
      "--harness <name>",
      "harness the default starts sessions on, one the agent carries",
    )
    .option(
      "--model <model>",
      "model the default starts sessions on, as <provider>/<model id> (see `dam agent models`)",
    )
    .option(
      "--setting <id=value>",
      "a per-session setting the default keeps, e.g. effort=high (repeatable; replaces the default's settings)",
      collect,
      [] as string[],
    )
    .option("--settings-default", "drop the default's per-session settings")
    .addOption(
      new Option(
        "--kind <kind>",
        "which default to change: chat (also `dam run`), or the legacy channel (Slack and Telegram) or scheduled default, which rows bound before profiles still follow",
      )
        .choices(["chat", "channel", "scheduled"])
        .default("chat"),
    )
    .option(
      "--same-as-chat",
      "with --kind channel or scheduled: drop that legacy default, so it follows the chat default again",
    )
    .addOption(
      new Option(
        "--tool-approval <approval>",
        "how every session of the agent approves tool calls unless the session picked its own: ask, auto, bypass (run every tool unasked), or default to remove it",
      ).choices([...toolApprovalSchema.options, TOOL_APPROVAL_UNSET]),
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option(
      "--json",
      "emit the agent's providers, harnesses and defaults, and the agent itself under `agent`",
    )
    .addHelpText(
      "after",
      "\nExamples:\n" +
        '  dam agent update my-agent --name "Release helper" --avatar compass\n' +
        "  dam agent update my-agent --model ibm/gpt-5.5\n" +
        "  dam agent update my-agent --harness codex --model openai/gpt-5.5 --setting effort=high\n" +
        '  dam agent update my-agent --provider "My provider" --remove-provider conn-123\n' +
        "  dam agent update my-agent --kind scheduled --model ibm/gpt-5-mini\n" +
        "  dam agent update my-agent --kind scheduled --same-as-chat\n" +
        "  dam agent update my-agent --tool-approval bypass\n",
    )
    .action(async (ref: string, opts: UpdateOpts) => {
      let settings: Record<string, string> | undefined;
      try {
        settings = parseSettingFlags(opts.setting);
      } catch (e) {
        invalid((e as Error).message);
      }
      const pairGiven =
        opts.harness !== undefined ||
        opts.model !== undefined ||
        settings !== undefined ||
        opts.settingsDefault === true;
      const providersGiven =
        opts.provider.length > 0 || opts.removeProvider.length > 0;
      if (opts.profile !== undefined && opts.kind !== "chat")
        invalid("only the chat default can name a profile");
      if (opts.profile !== undefined && pairGiven)
        invalid(
          "--profile names a profile instead of a harness, model or setting; pass one or the other",
        );
      const identityGiven =
        opts.name !== undefined ||
        opts.avatar !== undefined ||
        opts.avatarDefault === true;
      if (opts.sameAsChat && opts.kind === "chat")
        invalid("--same-as-chat needs --kind channel or --kind scheduled");
      if (opts.sameAsChat && pairGiven)
        invalid(
          "--same-as-chat drops the default, so it takes no --harness, --model or --setting",
        );
      if (settings && opts.settingsDefault)
        invalid("pass --setting or --settings-default, not both");
      if (
        !pairGiven &&
        !providersGiven &&
        !opts.sameAsChat &&
        !identityGiven &&
        opts.profile === undefined &&
        opts.toolApproval === undefined
      )
        invalid(
          "nothing to change: pass --name, --avatar, --avatar-default, --provider, --remove-provider, --profile, --harness, --model, --setting, --same-as-chat or --tool-approval",
        );

      const host = await resolveActiveHost(deps, opts.server);
      const agentService = deps.createAgentService(host);
      let agent = await resolveAgentOrExit(agentService, ref, host);
      const trpc = deps.buildTrpc(host);

      if (identityGiven)
        agent = await updateIdentityOrExit(agent, opts, {
          agentService,
          host,
        });

      let revoked: {
        before: SessionDefaultsView;
        ids: Set<string>;
        connections: readonly ConnectionView[];
      } | null = null;
      if (providersGiven) {
        const all = await trpcCall(() => trpc.connections.list.query());
        exitOnServiceError(all, host);
        const idsOf = (refs: readonly string[]): string[] =>
          refs.map((r) => {
            const found = resolveConnectionRef(all.value, r);
            if (!found)
              invalid(
                `unknown connection id or name: ${r}\nhint: run \`dam connection list\` to see ids and names`,
              );
            if (!isModelProvider(found))
              invalid(
                `${r} is not a model-provider connection; grant other connections with \`dam connection grant\``,
              );
            return found.id;
          });
        const revoke = idsOf(opts.removeProvider);
        const before =
          revoke.length > 0
            ? await trpcCall(() =>
                trpc.harnessConfig.sessionDefaults.query({ agentId: agent.id }),
              )
            : null;
        const updated = await trpcCall(() =>
          trpc.connections.updateAgentConnections.mutate({
            agentId: agent.id,
            grant: idsOf(opts.provider),
            revoke,
          }),
        );
        exitOnServiceError(updated, host);
        if (before && !before.ok)
          process.stderr.write(
            `warning: could not read the agent's defaults (${before.error.reason}), so a default on a removed provider was not moved\nhint: check them with \`dam agent get ${agent.name}\`\n`,
          );
        if (before?.ok)
          revoked = {
            before: before.value,
            ids: new Set(revoke),
            connections: all.value,
          };
      }

      if (opts.profile !== undefined) {
        const all = await trpcCall(() => trpc.profiles.list.query());
        exitOnServiceError(all, host);
        const profile = all.value.find(
          (p) => p.id === opts.profile || p.name === opts.profile,
        );
        if (!profile) invalid(`unknown profile: ${opts.profile}`);
        const set = await trpcCall(() =>
          trpc.harnessConfig.rememberSessionPair.mutate({
            agentId: agent.id,
            kind: "chat",
            harness: profile.harness,
            provider: null,
            model: profile.model,
            ...(Object.keys(profile.settings).length > 0 && {
              settings: profile.settings,
            }),
            profileId: profile.id,
          }),
        );
        exitOnServiceError(set, host);
      } else if (opts.sameAsChat && opts.kind !== "chat") {
        const kind = opts.kind;
        const cleared = await trpcCall(() =>
          trpc.harnessConfig.clearSessionDefault.mutate({
            agentId: agent.id,
            kind,
          }),
        );
        exitOnServiceError(cleared, host);
      } else if (pairGiven) {
        const [saved, status] = await Promise.all([
          trpcCall(() =>
            trpc.harnessConfig.sessionDefaults.query({ agentId: agent.id }),
          ),
          trpcCall(() =>
            trpc.harnessConfig.status.query({ agentId: agent.id }),
          ),
        ]);
        exitOnServiceError(saved, host);
        exitOnServiceError(status, host);
        const current = saved.value[opts.kind] ?? saved.value.chat;
        const pair =
          nextDefault(current, status.value.defaultHarness, opts, settings) ??
          invalid(
            "the agent has not reported its harnesses yet; pass --harness, or wake it (`dam agent restart`) and try again",
          );
        const remembered = await trpcCall(() =>
          trpc.harnessConfig.rememberSessionPair.mutate({
            agentId: agent.id,
            kind: opts.kind,
            ...pair,
          }),
        );
        exitOnServiceError(remembered, host);
      }

      if (opts.toolApproval !== undefined) {
        const toolApproval =
          opts.toolApproval === TOOL_APPROVAL_UNSET ? null : opts.toolApproval;
        const set = await trpcCall(() =>
          trpc.harnessConfig.setToolApproval.mutate({
            agentId: agent.id,
            toolApproval,
          }),
        );
        exitOnServiceError(set, host);
      }

      const setHere = new Set<DefaultKind>(
        opts.profile !== undefined
          ? ["chat"]
          : opts.sameAsChat || pairGiven
            ? [opts.kind]
            : [],
      );
      const defaultMoves = revoked
        ? await moveDefaultsOffRevoked(trpc, agent.id, {
            before: revoked.before,
            revoked: revoked.ids,
            connections: revoked.connections,
            skip: setHere,
          })
        : [];
      for (const move of defaultMoves)
        process.stderr.write(
          renderMove(move, agent.name, revoked?.connections ?? []),
        );

      const models = await readAgentModels(trpc, agent.id);
      if (opts.json) {
        process.stdout.write(
          `${JSON.stringify({ ...models, ...(revoked && { defaultMoves }), agent })}\n`,
        );
      } else {
        process.stdout.write(
          `✓ Updated ${agent.name}.\n${renderEntries([
            ["NAME", agent.name],
            ["AVATAR", renderAvatar(agent.avatar)],
            ...modelEntries(models),
          ])}`,
        );
      }
      process.exit(EXIT_SUCCESS);
    });
}

function renderMove(
  move: DefaultMove,
  agentName: string,
  connections: readonly ConnectionView[],
): string {
  const name = (id: string) => connections.find((c) => c.id === id)?.name ?? id;
  const which = `the ${move.kind} default${move.model ? ` (${move.model})` : ""}`;
  if (move.to !== null)
    return `note: ${which} moved from ${name(move.from)} to ${name(move.to)}\n`;
  const kind = move.kind === "chat" ? "" : ` --kind ${move.kind}`;
  return (
    `warning: ${which} ran on ${name(move.from)}, which the agent no longer holds, and it has no provider now` +
    (move.reason ? `: ${move.reason}` : "") +
    `\nhint: set one with \`dam agent update ${agentName}${kind} --model <provider>/<model id>\`; \`dam agent models ${agentName}\` lists them\n`
  );
}

async function updateIdentityOrExit(
  agent: AgentView,
  opts: UpdateOpts,
  deps: { agentService: AgentService; host: string },
): Promise<AgentView> {
  const avatar = await avatarFromFlagsOrExit(opts, {
    ...deps,
    current: agent.avatar,
  });
  const input = await parseOrExit(agentUpdateInputSchema, {
    id: agent.id,
    ...(opts.name !== undefined && { name: opts.name }),
    ...(avatar !== undefined && { avatar }),
  });
  const updated = await deps.agentService.updateIdentity(input);
  if (updated.ok) return updated.value;
  if (updated.error.kind === "not-found") {
    process.stderr.write(`error: no agent with id \`${agent.id}\`\n`);
    return process.exit(EXIT_AGENT_NOT_RESOLVED);
  }
  printServiceError(updated.error, deps.host);
  return process.exit(
    updated.error.kind === "transport" &&
      updated.error.serverCode === "CONFLICT"
      ? EXIT_INVALID_INPUT
      : EXIT_RUNTIME_FAILURE,
  );
}
