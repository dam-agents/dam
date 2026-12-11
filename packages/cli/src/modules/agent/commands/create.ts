import { Command } from "commander";
import { agentCreateInputSchema, PROVIDER_TEMPLATE_IDS } from "api-server-api";
import { CONNECTION_ID_PREFIX } from "../../connection/domain/connection-ref.js";
import {
  defaultProviderLine,
  startsOnLines,
  type AgentView,
} from "../domain/agent-view.js";
import { parseSettingFlags } from "../../shared/setting-flags.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";
import {
  classifyTrpcError,
  trpcCall,
  trpcErrorCode,
} from "../../shared/trpc/classify.js";
import { parseOrExit } from "../../shared/parse-or-exit.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { listTemplates } from "../../template/commands/list.js";
import { parseTimeout } from "../../shared/parse-timeout.js";
import type { AgentService } from "../services/agent-service.js";
import {
  printServiceError,
  exitOnServiceError,
} from "../../shared/trpc/print.js";
import {
  errorReason,
  parseEnvFlag,
  validateAgentName,
  unanswered,
} from "./create-helpers.js";
import { waitForRunningOrExit } from "./wait-or-exit.js";
import { runCreateFromKit } from "./create-from-kit.js";
import {
  flagsRefusedWithParent,
  runCreateSubAgent,
} from "./create-sub-agent.js";
import { KIT_REF_HELP } from "../../kit/commands/show.js";
import {
  addAvatarOptions,
  avatarFromFlagsOrExit,
  type AvatarOpts,
} from "./avatar-flags.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
  EXIT_SUCCESS,
} from "../../shared/exit-codes.js";

const DEFAULT_TIMEOUT_SECONDS = 120;

interface CreateOpts extends AvatarOpts {
  server?: string;
  parent?: string;
  kit?: string;
  commit?: string;
  connection: string[];
  slackChannel: string[];
  skipSchedule: string[];
  template?: string;
  provider?: string;
  harness?: string;
  model?: string;
  setting: string[];
  description?: string;
  env?: string[];
  wait?: boolean;
  timeout?: string;
  json?: boolean;
}

export function buildCreateCommand(
  deps: TrpcCommandDeps & {
    createAgentService: (host: string) => AgentService;
  },
): Command {
  const collect = (val: string, prev: string[]) => [...prev, val];
  const cmd = new Command("create")
    .description(
      "Create a new Agent on the active host, from a template or from a starter kit, or a sub-agent of an Agent",
    )
    .argument(
      "<name>",
      "Agent name (1+ chars; not `agent-` plus 16 hex characters, the shape of an ID)",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option(
      "--parent <ref>",
      "make a sub-agent of this Agent, by name or 'agent-…' ID: it runs on its parent's template and starts with one model provider its parent holds; goes with --description, the avatar flags, --harness, --model, --wait, --timeout and --json only",
    )
    .option(
      "--template <id>",
      "template id (default: the install's default template; see `dam template list`)",
    )
    .option(
      "--kit <kit>",
      `create the agent from a starter kit, as the web app does (see \`dam kit list\`); ${KIT_REF_HELP}`,
    )
    .option(
      "--commit <sha>",
      "with a --kit from a GitHub repository: the full commit `dam kit show` printed; refused when the repository has moved on",
    )
    .option(
      "--connection <id-or-name>",
      "with --kit: a connection to grant for what the kit needs, repeatable (see `dam kit show <kit>`)",
      collect,
      [] as string[],
    )
    .option(
      "--slack-channel <channel-id>",
      "with --kit: a Slack channel to bind, one you and the bot are both in, repeatable",
      collect,
      [] as string[],
    )
    .option(
      "--skip-schedule <name>",
      "with --kit: leave out one of the kit's schedules, repeatable",
      collect,
      [] as string[],
    )
    .option("--description <text>", "free-form description");
  return addAvatarOptions(cmd, "start with")
    .option(
      "--provider <id-or-name>",
      "model-provider connection id or unique name; the agent holds that provider alone and starts on a harness it runs (default: your preferred provider, the one `dam connection list --providers` marks: your default for new agents' provider, else the first your harness runs on; the output names the one granted)",
    )
    .option(
      "--harness <name>",
      "harness the agent's sessions start on (default: with --provider, one that provider runs, your default for new agents' harness first; else your default's harness, else the install's)",
    )
    .option(
      "--model <model>",
      "model the agent's chat default starts on, as <provider>/<model id>, on a provider it is granted (default: with --provider, the platform's preferred model of that provider for the harness)",
    )
    .option(
      "--setting <id=value>",
      "a per-session setting the chat default keeps, e.g. effort=high (repeatable; needs --model)",
      collect,
      [] as string[],
    )
    .option(
      "--env <KEY=VAL>",
      "env var, repeatable",
      (val: string, prev: string[]) => [...prev, val],
      [] as string[],
    )
    .option(
      "--wait",
      "poll until state == `running`; stops early on error or a refused start (pool full)",
    )
    .option(
      "--timeout <seconds>",
      `--wait timeout in seconds (default ${DEFAULT_TIMEOUT_SECONDS})`,
    )
    .option(
      "--json",
      "emit raw Agent JSON instead of the default summary, with startsOn { harness, model (null: the automatic model), providers: [{ connectionId, source: named|profile|kit|template|harness, harnesses }] } and, when no --provider was named, defaultProvider { connectionId, source: profile|kit|template|harness, profile: { name, model, harness } | null }; with --kit, { agent, kit, skills, skillsError, steps }, each step { kind, required, what, note?, command, done }, done null when not checked",
    )
    .addHelpText(
      "after",
      [
        "",
        "Examples:",
        "  dam agent create my-agent",
        '  dam agent create my-agent --provider "My provider" --wait',
        "  dam agent create my-agent --provider conn-123 --harness claude-code --model anthropic/claude-opus-5-5 --setting effort=high",
        '  dam agent create my-agent --template default --provider conn-123 --description "Coding helper"',
        "  dam agent create my-agent --avatar spark",
        "  dam agent create researcher --kit spotlights --connection github --json",
        '  dam agent create tester --parent builder --description "Runs the tests" --wait',
        "",
      ].join("\n"),
    )
    .action(async (name: string, opts: CreateOpts) => {
      await runCreate(name, opts, deps);
    });
}

type CreateDeps = Parameters<typeof buildCreateCommand>[0];

/* UNIT_BOUNDARY_DESCRIPTION: the names the summary prints beside each id; a key without credential reads gets none, and the ids alone. */
async function connectionNames(trpc: TrpcClient): Promise<Map<string, string>> {
  const connections = await trpcCall(() => trpc.connections.list.query());
  return new Map(
    connections.ok ? connections.value.map((c) => [c.id, c.name]) : [],
  );
}

async function runCreate(
  name: string,
  opts: CreateOpts,
  deps: CreateDeps,
): Promise<void> {
  const nameCheck = validateAgentName(name);
  if (!nameCheck.ok) {
    if (nameCheck.error === "id-shape") {
      process.stderr.write(
        `error: agent name \`${name}\` has the shape of an agent ID (\`agent-\` and 16 hex characters)\n`,
      );
    } else {
      process.stderr.write("error: agent name cannot be empty\n");
    }
    process.exit(EXIT_INVALID_INPUT);
  }

  if (opts.parent !== undefined) {
    const refused = flagsRefusedWithParent(opts);
    if (refused.length > 0) {
      process.stderr.write(
        `error: ${refused.join(", ")} cannot go with --parent: a sub-agent runs on its parent's template and starts with a model provider its parent holds, and nothing else
`,
      );
      process.exit(EXIT_INVALID_INPUT);
    }
  }

  const template = opts.template;
  const kitOnly = [
    opts.commit !== undefined && "--commit",
    opts.connection.length > 0 && "--connection",
    opts.slackChannel.length > 0 && "--slack-channel",
    opts.skipSchedule.length > 0 && "--skip-schedule",
  ].filter((f): f is string => f !== false);
  if (opts.kit === undefined && kitOnly.length > 0) {
    process.stderr.write(`error: ${kitOnly.join(", ")} only go with --kit\n`);
    process.exit(EXIT_INVALID_INPUT);
  }
  if (opts.kit !== undefined) {
    const notWithKit = [
      opts.provider !== undefined && "--provider",
      opts.harness !== undefined && "--harness",
      opts.model !== undefined && "--model",
      opts.setting.length > 0 && "--setting",
      opts.description !== undefined && "--description",
      (opts.env ?? []).length > 0 && "--env",
    ].filter((f): f is string => f !== false);
    if (notWithKit.length > 0) {
      process.stderr.write(
        `error: ${notWithKit.join(", ")} cannot go with --kit: the kit decides those; change them with \`dam agent update\` once it is created\n`,
      );
      process.exit(EXIT_INVALID_INPUT);
    }
  }

  let settings: Record<string, string> | undefined;
  try {
    settings = parseSettingFlags(opts.setting);
  } catch (e) {
    process.stderr.write(`error: ${(e as Error).message}\n`);
    process.exit(EXIT_INVALID_INPUT);
  }
  if (settings !== undefined && opts.model === undefined) {
    process.stderr.write(
      "error: --setting goes with --model, the model the settings belong to\n",
    );
    process.exit(EXIT_INVALID_INPUT);
  }

  const envResult = parseEnvFlag(opts.env ?? []);
  if (!envResult.ok) {
    if (envResult.error.kind === "missing-equals") {
      process.stderr.write(
        `error: invalid \`--env\` value \`${envResult.error.input}\`; expected KEY=VAL\n`,
      );
    } else {
      process.stderr.write(
        `error: invalid env var name \`${envResult.error.key}\`; must match [A-Z_][A-Z0-9_]*\n`,
      );
    }
    process.exit(EXIT_INVALID_INPUT);
  }
  const env = envResult.value.vars;
  for (const dup of envResult.value.duplicates) {
    process.stderr.write(
      `warning: \`--env ${dup}=…\` was provided multiple times; using the last value\n`,
    );
  }

  const timeoutSeconds = parseTimeout(opts.timeout, DEFAULT_TIMEOUT_SECONDS);
  if (timeoutSeconds === null) {
    process.stderr.write(
      `error: invalid \`--timeout\` value \`${opts.timeout}\`; expected positive integer\n`,
    );
    process.exit(EXIT_INVALID_INPUT);
  }

  const host = await resolveActiveHost(deps, opts.server);

  if (opts.parent !== undefined)
    return runCreateSubAgent(
      name,
      { ...opts, parent: opts.parent },
      { host, timeoutSeconds },
      deps,
    );

  if (opts.kit !== undefined)
    return runCreateFromKit(
      name,
      { ...opts, kit: opts.kit },
      { host, timeoutSeconds },
      deps,
    );

  const trpc = deps.buildTrpc(host);
  const tmplResult = await listTemplates(trpc);
  exitOnServiceError(tmplResult, host);
  if (
    template !== undefined &&
    !tmplResult.value.some((t) => t.id === template)
  ) {
    process.stderr.write(
      `error: unknown template \`${template}\`; available: ${tmplResult.value.map((t) => t.id).join(", ") || "(none)"}\n`,
    );
    process.exit(EXIT_INVALID_INPUT);
  }
  let providerConnectionId = opts.provider;
  if (
    providerConnectionId !== undefined &&
    !providerConnectionId.startsWith(CONNECTION_ID_PREFIX)
  ) {
    const connections = await trpcCall(() => trpc.connections.list.query());
    if (!connections.ok) {
      printServiceError(connections.error, host);
      process.stderr.write(
        "hint: provider name lookup requires credentials:read; pass --provider <connection-id> to create with agents:manage alone\n",
      );
      process.exit(EXIT_RUNTIME_FAILURE);
    }
    const matches = connections.value.filter(
      (connection) =>
        PROVIDER_TEMPLATE_IDS.has(connection.templateId) &&
        connection.name === opts.provider,
    );
    if (matches.length !== 1) {
      process.stderr.write(
        matches.length === 0
          ? `error: no model-provider connection matches '${opts.provider}'; run \`dam connection list\` to choose a provider, or \`dam connection connect\` to add one\n`
          : `error: multiple model-provider connections are named '${opts.provider}'; pass a connection id from \`dam connection list\`\n`,
      );
      process.exit(EXIT_INVALID_INPUT);
    }
    providerConnectionId = matches[0]!.id;
  }
  const avatar = await avatarFromFlagsOrExit(opts, {
    agentService: deps.createAgentService(host),
    host,
  });
  const createInput = await parseOrExit(agentCreateInputSchema, {
    name,
    ...(template !== undefined && { templateId: template }),
    ...(providerConnectionId !== undefined && {
      connectionIds: [providerConnectionId],
      providerConnectionId,
    }),
    ...(opts.harness !== undefined && { harness: opts.harness }),
    ...(opts.model !== undefined && { model: opts.model }),
    ...(settings !== undefined && { settings }),
    description: opts.description,
    ...(avatar != null && { avatar }),
    env: env.length > 0 ? env : undefined,
  });
  let agent: AgentView;
  try {
    agent = await trpc.agents.create.mutate(createInput);
  } catch (e) {
    if (trpcErrorCode(e) === "BAD_REQUEST") {
      process.stderr.write(
        `error: failed to create agent: ${errorReason(e)}\n`,
      );
      process.exit(EXIT_INVALID_INPUT);
    }
    if (trpcErrorCode(e) === "NOT_FOUND") {
      process.stderr.write(
        `error: template \`${template ?? "default"}\` was deleted while creating; retry\n`,
      );
      process.exit(EXIT_RUNTIME_FAILURE);
    }
    const classified = classifyTrpcError(e);
    if (!classified.ok && unanswered(classified.error)) {
      printServiceError(classified.error, host);
      process.exit(EXIT_RUNTIME_FAILURE);
    }
    process.stderr.write(`error: failed to create agent: ${errorReason(e)}\n`);
    process.exit(EXIT_RUNTIME_FAILURE);
  }

  const finalAgent = opts.wait
    ? await waitForRunningOrExit(deps.createAgentService(host), agent, {
        host,
        name,
        timeoutSeconds,
        graceSeconds: 0,
        json: opts.json,
        showIdOnError: true,
        refreshContext: "after wait timeout",
      })
    : agent;
  const created: AgentView = {
    ...finalAgent,
    ...(agent.defaultProvider && { defaultProvider: agent.defaultProvider }),
    ...(agent.startsOn && { startsOn: agent.startsOn }),
  };
  const names =
    !opts.json && (created.defaultProvider || created.startsOn)
      ? await connectionNames(trpc)
      : new Map<string, string>();
  const started = created.startsOn
    ? startsOnLines(created.startsOn, {
        agentName: created.name,
        nameOf: (id) => names.get(id),
      })
    : { out: [], err: [] };

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(created)}\n`);
  } else {
    process.stdout.write(
      `✓ Created agent "${created.name}" (${created.id}). State: ${created.state}.\n`,
    );
    if (created.defaultProvider)
      process.stdout.write(
        `${defaultProviderLine(
          created.defaultProvider,
          names.get(created.defaultProvider.connectionId),
        )}\n`,
      );
    for (const line of started.out) process.stdout.write(`${line}\n`);
  }
  for (const line of started.err) process.stderr.write(`${line}\n`);
  process.exit(EXIT_SUCCESS);
}
