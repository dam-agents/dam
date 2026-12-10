import { subAgentCreateInputSchema } from "api-server-api";
import { parseOrExit } from "../../shared/parse-or-exit.js";
import {
  classifyTrpcError,
  trpcErrorCode,
} from "../../shared/trpc/classify.js";
import { printServiceError } from "../../shared/trpc/print.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
  EXIT_SUCCESS,
} from "../../shared/exit-codes.js";
import { agentLinkLine } from "../domain/agent-link.js";
import type { AgentView } from "../domain/agent-view.js";
import type { AgentService } from "../services/agent-service.js";
import { avatarFromFlagsOrExit, type AvatarOpts } from "./avatar-flags.js";
import { errorReason } from "./create-helpers.js";
import { resolveAgentOrExit } from "./errors.js";
import { waitForRunningOrExit } from "./wait-or-exit.js";

export interface SubAgentCreateOpts extends AvatarOpts {
  parent: string;
  harness?: string;
  model?: string;
  description?: string;
  wait?: boolean;
  json?: boolean;
}

export interface SubAgentCreateDeps {
  buildTrpc: (host: string) => TrpcClient;
  createAgentService: (host: string) => AgentService;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the flags of `dam agent create` that do not go
 * with `--parent`, each with what it would have set. A sub-agent is made
 * from a closed list of fields, so anything that would hand it a template, a
 * provider, a connection, a setting or an environment variable is refused
 * here by name, before any call.
 */
export function flagsRefusedWithParent(opts: {
  template?: string;
  kit?: string;
  commit?: string;
  provider?: string;
  connection: readonly string[];
  slackChannel: readonly string[];
  skipSchedule: readonly string[];
  setting: readonly string[];
  env?: readonly string[];
}): string[] {
  return [
    opts.template !== undefined && "--template",
    opts.kit !== undefined && "--kit",
    opts.commit !== undefined && "--commit",
    opts.provider !== undefined && "--provider",
    opts.connection.length > 0 && "--connection",
    opts.slackChannel.length > 0 && "--slack-channel",
    opts.skipSchedule.length > 0 && "--skip-schedule",
    opts.setting.length > 0 && "--setting",
    (opts.env ?? []).length > 0 && "--env",
  ].filter((flag): flag is string => flag !== false);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: `dam agent create <name> --parent <ref>` makes a
 * sub-agent of the Agent named, through the one call the server offers for
 * it. The call carries the name, a description, an avatar, a harness and a
 * model, and nothing else: the server decides the rest from the parent. A
 * refusal is printed in the server's own words and exits non-zero.
 */
export async function runCreateSubAgent(
  name: string,
  opts: SubAgentCreateOpts,
  context: { host: string; timeoutSeconds: number },
  deps: SubAgentCreateDeps,
): Promise<void> {
  const { host, timeoutSeconds } = context;
  const agentService = deps.createAgentService(host);
  const parent = await resolveAgentOrExit(agentService, opts.parent, host);
  const avatar = await avatarFromFlagsOrExit(opts, { agentService, host });
  const input = await parseOrExit(subAgentCreateInputSchema, {
    parentId: parent.id,
    name,
    ...(opts.description !== undefined && { description: opts.description }),
    ...(avatar != null && { avatar }),
    ...(opts.harness !== undefined && { harness: opts.harness }),
    ...(opts.model !== undefined && { model: opts.model }),
  });

  let made: AgentView;
  try {
    made = await deps.buildTrpc(host).agents.createSubAgent.mutate(input);
  } catch (e) {
    const classified = classifyTrpcError(e);
    if (!classified.ok && classified.error.kind === "auth-required") {
      printServiceError(classified.error, host);
      process.exit(EXIT_RUNTIME_FAILURE);
    }
    process.stderr.write(
      `error: failed to create a sub-agent of "${parent.name}": ${errorReason(e)}\n`,
    );
    process.exit(
      trpcErrorCode(e) === "BAD_REQUEST"
        ? EXIT_INVALID_INPUT
        : EXIT_RUNTIME_FAILURE,
    );
  }

  const agent = opts.wait
    ? await waitForRunningOrExit(agentService, made, {
        host,
        name,
        timeoutSeconds,
        graceSeconds: 0,
        json: opts.json,
        showIdOnError: true,
        refreshContext: "after wait timeout",
      })
    : made;

  process.stdout.write(
    opts.json
      ? `${JSON.stringify(agent)}\n`
      : `✓ Created agent "${agent.name}" (${agent.id}), a sub-agent of "${parent.name}". State: ${agent.state}.\n` +
          `${agentLinkLine(agent)}\n`,
  );
  process.exit(EXIT_SUCCESS);
}
