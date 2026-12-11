import { Command } from "commander";
import type { AgentSecretOptions } from "api-server-api";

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

export type AgentSecretDeps = TrpcCommandDeps & {
  createAgentService: (host: string) => AgentService;
};

type Opts = { server?: string; json?: boolean; agent?: string };

const SERVER = [
  "--server <url>",
  "override the configured server URL for this call",
] as const;

async function call<T>(
  deps: AgentSecretDeps,
  opts: Opts,
  fn: (trpc: TrpcClient, agentId: string) => Promise<T>,
): Promise<T> {
  const host = await resolveActiveHost(deps, opts.server);
  const agentId = await agentIdOrCallingAgentOrExit(
    deps.createAgentService,
    host,
    opts.agent,
    "name the agent the secret is for with --agent <agent>",
  );
  const result = await trpcCall(() => fn(deps.buildTrpc(host), agentId));
  exitOnServiceError(result, host);
  return result.value;
}

/* UNIT_BOUNDARY_DESCRIPTION: an input of a template written as `<name>=<value>`: the name is everything before the first "=", the value everything after it. */
export function parseInput(raw: string): [string, string] | undefined {
  const at = raw.indexOf("=");
  return at <= 0 ? undefined : [raw.slice(0, at), raw.slice(at + 1)];
}

function renderOptions(options: AgentSecretOptions): string {
  const lines = ["Templates the owner can be asked to connect:"];
  if (options.templates.length === 0) lines.push("  none");
  for (const t of options.templates) {
    lines.push(
      `  ${printable(t.templateId)}  ${printable(t.name)} (${printable(t.authKind)}), sends its secret to ${t.hosts.map((h) => printable(h)).join(", ")}`,
    );
    for (const i of t.inputs ?? [])
      lines.push(
        `    --input ${printable(i.name)}=…  ${printable(i.label)}${i.required ? ", required" : ""}${i.values ? `, one of ${i.values.map((v) => printable(v)).join(", ")}` : ""}${i.hint ? ` — ${printable(i.hint)}` : ""}`,
      );
  }
  lines.push("Connections whose secret the owner can be asked to replace:");
  if (options.connections.length === 0) lines.push("  none");
  for (const c of options.connections)
    lines.push(
      `  ${printable(c.connectionId)}  ${printable(c.name)} (${printable(c.templateId)})`,
    );
  return lines.map((l) => `${l}\n`).join("");
}

export function buildSecretOptionsCommand(deps: AgentSecretDeps): Command {
  return new Command("secret-options")
    .description(
      "List what an agent may ask its owner to type a secret for: the templates whose secret goes only to the hosts they preset, and the agent's connections that hold a secret",
    )
    .option(...AGENT_OPTION)
    .option(...SERVER)
    .option("--json", "emit { templates, connections } as JSON")
    .action(async (opts: Opts) => {
      const options = await call(deps, opts, (trpc, agentId) =>
        trpc.connections.agentSecretOptions.query({ agentId }),
      );
      return writeStdoutAndExit(
        opts.json ? `${JSON.stringify(options)}\n` : renderOptions(options),
        EXIT_SUCCESS,
      );
    });
}

/* UNIT_BOUNDARY_DESCRIPTION: what a request asks for, from its options: a new secret for one connection, or a new connection from a template with its name and inputs; or why the options ask for neither. */
export function askedOf(
  opts: { template?: string; name?: string; connection?: string },
  inputs: readonly [string, string][],
):
  | { connectionId: string }
  | { templateId: string; name: string; inputs?: Record<string, string> }
  | string {
  if (opts.connection !== undefined)
    return opts.template === undefined &&
      opts.name === undefined &&
      inputs.length === 0
      ? { connectionId: opts.connection }
      : "pass --connection alone, or --template and --name";
  if (opts.template === undefined || opts.name === undefined)
    return "pass --template and --name for a new connection, or --connection for a new secret";
  return {
    templateId: opts.template,
    name: opts.name,
    ...(inputs.length > 0 && { inputs: Object.fromEntries(inputs) }),
  };
}

export function buildRequestSecretCommand(deps: AgentSecretDeps): Command {
  return new Command("request-secret")
    .description(
      "Ask an agent's owner to type a secret on a platform page, instead of in a chat: a new connection from a template, or a new secret for one of the agent's connections. It prints a one-time link for the owner, valid for ten minutes; hand it over and never ask for the secret itself. Nobody but the owner sees what is typed, and a connection the page makes is granted to the agent",
    )
    .option("--template <id>", "make a new connection from this template")
    .option("--name <name>", "the new connection's name")
    .option(
      "--input <name=value>",
      "an input of the template that is no secret, as `dam connection secret-options` lists them; repeatable",
      (value: string, acc: string[]) => [...acc, value],
      [] as string[],
    )
    .option(
      "--connection <id>",
      "ask for a new secret for this connection of the agent instead",
    )
    .option(...AGENT_OPTION)
    .option(...SERVER)
    .option("--json", "emit { requestId, url, expiresAt } as JSON")
    .addHelpText(
      "after",
      "\nExamples:\n" +
        "  dam connection request-secret --template openai --name OpenAI\n" +
        "  dam connection request-secret --connection conn-3f9c2b7e\n" +
        "  dam connection secret-status <request-id>\n",
    )
    .action(
      async (
        opts: Opts & {
          template?: string;
          name?: string;
          input: string[];
          connection?: string;
        },
      ) => {
        const inputs = opts.input.map(parseInput);
        const bad = opts.input.find((_, i) => inputs[i] === undefined);
        if (bad !== undefined) {
          process.stderr.write(
            `error: invalid input "${printable(bad)}": write each as <name>=<value>\n`,
          );
          process.exit(EXIT_INVALID_INPUT);
        }
        const asked = askedOf(opts, inputs as [string, string][]);
        if (typeof asked === "string") {
          process.stderr.write(`error: ${asked}\n`);
          process.exit(EXIT_INVALID_INPUT);
        }
        const ticket = await call(deps, opts, (trpc, agentId) =>
          trpc.connections.requestAgentSecret.mutate({ agentId, ...asked }),
        );
        if (opts.json)
          return writeStdoutAndExit(
            `${JSON.stringify({
              requestId: ticket.requestId,
              url: ticket.url,
              expiresAt: ticket.expiresAt,
            })}\n`,
            EXIT_SUCCESS,
          );
        return writeStdoutAndExit(
          `Give the agent's owner this one-time link; only they can open it, until ${ticket.expiresAt}:\n${printable(ticket.url)}\n` +
            `Request ${printable(ticket.requestId)}: \`dam connection secret-status ${printable(ticket.requestId)}\` says when it is saved.\n`,
          EXIT_SUCCESS,
        );
      },
    );
}

export function buildSecretStatusCommand(deps: AgentSecretDeps): Command {
  return new Command("secret-status")
    .description(
      "Show where a secret request made for an agent stands: pending, saved, cancelled or expired. Once saved it names the connection, never the secret",
    )
    .argument("<request-id>", "the id `dam connection request-secret` printed")
    .option(...AGENT_OPTION)
    .option(...SERVER)
    .option("--json", "emit { status, connectionId?, granted? } as JSON")
    .action(async (requestId: string, opts: Opts) => {
      const state = await call(deps, opts, (trpc, agentId) =>
        trpc.connections.agentSecretRequestStatus.query({ agentId, requestId }),
      );
      if (opts.json)
        return writeStdoutAndExit(`${JSON.stringify(state)}\n`, EXIT_SUCCESS);
      return writeStdoutAndExit(
        `${state.status}${state.connectionId ? `: connection ${printable(state.connectionId)}${state.granted === false ? ", not granted to the agent" : ""}` : ""}\n`,
        EXIT_SUCCESS,
      );
    });
}
