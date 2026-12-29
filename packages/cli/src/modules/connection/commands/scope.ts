import { Command } from "commander";
import {
  DAM_TEMPLATE_ID,
  type ConnectionToolAccess,
  type ConnectionView,
  type GitHubAppInstallationProbe,
  type GitHubUserTokenProbe,
  type ToolMode,
} from "api-server-api";
import type { Result } from "../../../result.js";
import type { AuthRequiredError, TransportError } from "../../shared/errors.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";
import type { AgentService } from "../../agent/index.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import {
  resolveConnectionRef,
  unresolvedConnectionRef,
} from "../domain/connection-ref.js";
import {
  formatToolMode,
  LATER_GRANT_HELP,
  parseToolMode,
  TOOL_MODE_FLAG_HINT,
  toolModeNote,
} from "../domain/tool-mode.js";
import {
  hasToolAccessFlags,
  parseToolAccessFlags,
} from "../domain/grant-tool-access.js";
import {
  childrenOf,
  grantHint,
  parentKindOf,
  parentLabel,
  parentOf,
} from "../domain/github-parent.js";
import {
  FULL_ACCESS_CONFLICT,
  formatScope,
  hasScopeFlags,
  reachLines,
  type ScopeFlags,
  type ScopeKind,
  scopeKindOf,
  scopeOf,
} from "../domain/github-scope.js";
import { grantScopeKindOf } from "../domain/github-grant.js";
import { scopeGrantToolAccess } from "./grant-tool-access.js";
import {
  changesSwitches,
  type KeySwitchChange,
  refuseSwitchChange,
  scopeGrantPlatformAccess,
} from "./grant-platform-access.js";
import { scopeGrantGithubAccess } from "./grant-github-access.js";

const collect = (v: string, acc: string[]): string[] => [...acc, v];
const collectList = (v: string, acc: string[]): string[] => [
  ...acc,
  ...v
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== ""),
];

interface ScopeOpts extends ScopeFlags {
  fullAccess?: boolean;
  mode?: string;
  agent?: string;
  read?: string;
  write?: string;
  tool: string[];
  resetTool: string[];
  when: string[];
  clearWhen: string[];
  asItself?: boolean;
  asOwner?: boolean;
  switchOn: string[];
  switchOff: string[];
  allSwitchesOn?: boolean;
  server?: string;
  json?: boolean;
}

type Available = GitHubUserTokenProbe | GitHubAppInstallationProbe;

export function buildScopeCommand(
  deps: TrpcCommandDeps & {
    createAgentService: (host: string) => AgentService;
  },
): Command {
  return new Command("scope")
    .description(
      "Show what a GitHub sign-in or installation reaches and set what one agent reaches through it, " +
        "or show and set the tool access of an MCP connection, such as a Slack Account, for one agent or for the agents that hold it",
    )
    .argument(
      "<id-or-name>",
      "Connection id ('conn-…') or unique name (from `dam connection list`); " +
        "a GitHub sign-in or installation shows what it reaches, and with --agent what that agent reaches through it",
    )
    .option(
      "--account <login>",
      "with --agent, on a GitHub sign-in: limit the agent to the app's installation on this user or organization",
    )
    .option(
      "--repositories <names>",
      "with --agent: limit the agent to these repository names, space- or comma-separated; empty lifts the repository limit and keeps the others",
    )
    .option(
      "--repository-ids <ids>",
      "with --agent: limit the agent to these numeric repository ids; takes precedence over --repositories",
    )
    .option(
      "--permissions <pairs>",
      "with --agent: limit the agent to these name:level permissions, e.g. contents:read issues:write; empty lifts the permission limit and keeps the others",
    )
    .option(
      "--full-access",
      "with --agent: remove every limit, so the agent reaches every account, repository and permission " +
        "the GitHub sign-in or installation reaches",
    )
    .option(
      "--mode <mode>",
      "set the tool mode of an MCP connection: allow-all (every tool call passes), " +
        "read-only (only the tools that read pass) or needs-approval (the tools that read pass, every other tool call waits until someone approves it). " +
        "It sets the agents that hold the connection now, in place of their own tool access. " +
        "An agent granted later can start stricter, see below",
    )
    .option(
      "--agent <agent>",
      "show or set what this agent alone gets: its tool access on an MCP connection, or what it reaches through a GitHub sign-in or installation (Agent Ref: name or 'agent-…' ID)",
    )
    .option(
      "--read <rule>",
      "with --agent: the rule for the tools that read: allow, ask (wait until someone approves the call) or block",
    )
    .option(
      "--write <rule>",
      "with --agent: the rule for every other tool, also a tool the list does not name: allow, ask or block",
    )
    .option(
      "--tool <name=rule>",
      "with --agent: give one tool its own rule, e.g. slack_add_reaction=allow (repeatable)",
      collect,
      [] as string[],
    )
    .option(
      "--reset-tool <name>",
      "with --agent: drop a tool's own rule, so it follows its group again (repeatable)",
      collect,
      [] as string[],
    )
    .option(
      "--when <tool=json>",
      "with --agent: add a rule for the calls of one tool whose arguments match it, as JSON, see below (repeatable)",
      collect,
      [] as string[],
    )
    .option(
      "--clear-when <tool>",
      "with --agent: drop every argument rule of a tool; with --when for the same tool, replace them (repeatable)",
      collect,
      [] as string[],
    )
    .option(
      "--as-itself",
      "with --agent, on the platform's own connection: the agent holds the connection as itself, with a key of its own",
    )
    .option(
      "--as-owner",
      "with --agent, on the platform's own connection: the agent calls the platform as you again, with everything you can do",
    )
    .option(
      "--switch-off <switches>",
      "with --agent, on the platform's own connection: switch off what the agent's own key may do, by switch, comma-separated (repeatable)",
      collectList,
      [] as string[],
    )
    .option(
      "--switch-on <switches>",
      "with --agent, on the platform's own connection: switch it back on, by switch, comma-separated (repeatable)",
      collectList,
      [] as string[],
    )
    .option(
      "--all-switches-on",
      "with --agent, on the platform's own connection: turn every switch there is on",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option(
      "--json",
      "emit JSON: a GitHub sign-in or installation gives { id, name, kind, isParent: true, connections, available }, " +
        "where available lists what it reaches and connections those an earlier release made from it, " +
        'and with --agent { id, name, kind: "grant-scope", agentId, agentName, scope }, null for full access; ' +
        'an MCP connection gives { id, name, kind: "tool-mode", toolAccess }, ' +
        'with --agent { id, name, kind: "grant-tool-access", agentId, agentName, grantToolAccess: { read, write, overrides } }, ' +
        'or on the platform\'s own connection { id, name, kind: "grant-scope", agentId, agentName, scope }, null when the agent acts as you, ' +
        "a connection an earlier release made from a sign-in or installation gives { id, name, kind, scope, parentId, available }",
    )
    .addHelpText(
      "after",
      "\nExamples:\n" +
        "  dam connection scope github   # show what the sign-in reaches\n" +
        "  dam connection scope github --agent coder   # show what one agent reaches\n" +
        "  dam connection scope github --agent coder --account acme --repositories api,web \\\n" +
        "      --permissions contents:read,pull_requests:write\n" +
        "  dam connection scope my-github-app --agent coder --repositories api\n" +
        "  dam connection scope github --agent coder --full-access\n" +
        "  dam connection scope slack                       # show its tool mode\n" +
        "  dam connection scope slack --mode allow-all      # its agents may post as you\n" +
        "  dam connection scope slack --mode read-only      # its agents only read\n" +
        "  dam connection scope my-mcp --mode needs-approval # its agents ask before writes\n" +
        "  dam connection scope slack --agent standup       # show one agent's tool access\n" +
        "  dam connection scope slack --agent standup --write ask \\\n" +
        "      --tool slack_add_reaction=allow              # writes wait, reactions pass\n" +
        "  dam connection scope my-mcp --agent coder --tool issue_write=ask \\\n" +
        '      --when \'issue_write={"matchExpressions":[{"key":"repo","operator":"In","values":["my-notes"]}],"rule":"allow"}\'\n' +
        "      # it writes issues in one repository without asking\n" +
        "  dam connection scope dam --agent helper --as-itself # it calls the platform as itself\n" +
        "  dam connection scope dam --agent helper --switch-off sub-agent-schedules\n" +
        "      # it may no longer manage its sub-agents' schedules\n" +
        "\nA GitHub sign-in or GitHub App installation is connected whole. What an\n" +
        "agent reaches through it is the scope on that agent's grant: set it with\n" +
        "--agent and the scope flags. An agent that does not hold it yet is given it\n" +
        "with that scope in one step. A flag you leave out keeps that part of the\n" +
        "agent's scope. Through a sign-in an agent reaches one account once it is\n" +
        "limited; with the app installed on one account only, --account may be left\n" +
        "out. The token never does more than the person who signed in can.\n" +
        "\nFull access is an explicit choice: pass --full-access with --agent, or give\n" +
        "the sign-in or installation with `dam connection grant`. A change that would\n" +
        "leave an agent with no limit at all is refused.\n" +
        "A connection that an earlier release made from a sign-in or installation is\n" +
        "shown, and can no longer be changed: the platform turns it into a grant of\n" +
        "the sign-in or installation for each agent that holds it.\n" +
        "\nAn MCP connection has a tool mode: allow all, read only or needs approval.\n" +
        "A Slack Account is read only unless you choose another mode. --mode sets\n" +
        "every agent that holds the connection now, and drops its own tool access.\n" +
        "The platform's gateway enforces it from the agent's next request, whatever\n" +
        "the harness. An MCP server connected with no auth offers allow all alone.\n" +
        "`dam connection tools <connection>` lists the tools and which ones read.\n" +
        LATER_GRANT_HELP +
        "\nWith --agent, tool access belongs to that one agent on the connection, and\n" +
        "no other agent changes. Each tool has a rule: allow, ask (the call waits\n" +
        "until someone approves it) or block. --read sets the rule of the tools that\n" +
        "read, --write the rule of every other tool, and --tool gives one tool its own\n" +
        "rule. A flag you leave out keeps that part.\n" +
        "\n--when gives some calls of a tool another rule, in the form of Kubernetes\n" +
        'matchExpressions. All of them must hold: "In" (the value of "key" is one of\n' +
        '"values"), "NotIn" (it is none of them, or the call has no such argument),\n' +
        '"Exists" or "DoesNotExist". For a list: "AnyIn" (some item is one of "values"),\n' +
        '"AnyNotIn" (some item is not), "AllIn" (every item is) or "AllNotIn" (none is).\n' +
        "An empty list satisfies the last two, and a call without the argument none of\n" +
        "these four. A rule says nothing about other arguments. When several rules\n" +
        "match, the strictest holds.\n" +
        'Values are compared exactly: "closed" is not " Closed ", and 42 is not "42".\n' +
        "A block stops only the exact value it names, and another spelling gets the\n" +
        "tool's own rule. If that matters, let the tool ask, and allow the values you\n" +
        "expect. A list never equals a value: In and NotIn are not for lists. Of an\n" +
        "object a rule reads only whether it is there. A rule names an argument in\n" +
        "plain ASCII. Since a server may read names in any letter case, or also\n" +
        "ignoring dashes and underscores, a call is read all three ways and the\n" +
        "strictest rule holds: a block on state also stops State.\n" +
        "\nOn the platform's own connection, --agent shows whether that agent calls the\n" +
        "platform as you or as itself. Every agent holds it as itself unless you chose\n" +
        "otherwise, and `dam connection grant` gives it the same way. --as-itself\n" +
        "gives an agent a key of its own, which may do what an agent may on itself and\n" +
        "its sub-agents; the security log names the agent. --as-owner gives it your\n" +
        "access and revokes its key. As itself, the command lists the switches of its\n" +
        "key: --switch-off and --switch-on change the ones you name and keep the rest,\n" +
        "and --all-switches-on turns them all on. Reading is always on. A new grant has\n" +
        "every switch but create-sub-agents and apps, and a switch added later stays off\n" +
        "until you turn it on. Only you can set this, signed in with `dam auth login`:\n" +
        "an API key, and so an agent, is refused.\n",
    )
    .action(async (ref: string, opts: ScopeOpts) => {
      const json = opts.json ?? false;
      if (opts.fullAccess && hasScopeFlags(opts)) {
        process.stderr.write(`error: ${FULL_ACCESS_CONFLICT}\n`);
        process.exit(EXIT_INVALID_INPUT);
      }
      const mode =
        opts.mode === undefined ? undefined : parseToolMode(opts.mode);
      if (mode === null) {
        process.stderr.write(`error: ${TOOL_MODE_FLAG_HINT}\n`);
        process.exit(EXIT_INVALID_INPUT);
      }
      const accessFlags = {
        read: opts.read,
        write: opts.write,
        tool: opts.tool,
        resetTool: opts.resetTool,
        when: opts.when,
        clearWhen: opts.clearWhen,
      };
      const change = parseToolAccessFlags(accessFlags);
      if (!change.ok) {
        process.stderr.write(`error: ${change.error}\n`);
        process.exit(EXIT_INVALID_INPUT);
      }
      if (opts.agent === undefined && hasToolAccessFlags(accessFlags)) {
        process.stderr.write(
          "error: --read, --write, --tool, --reset-tool, --when and --clear-when set the tool access of one agent; pass --agent <agent>\n",
        );
        process.exit(EXIT_INVALID_INPUT);
      }
      if (opts.agent !== undefined && mode !== undefined) {
        process.stderr.write(
          "error: --mode sets the agents that hold the connection now, --agent one agent; pass one of them\n",
        );
        process.exit(EXIT_INVALID_INPUT);
      }
      const host = await resolveActiveHost(deps, opts.server);
      const trpc = deps.buildTrpc(host);

      const listed = await trpcCall(() => trpc.connections.list.query());
      exitOnServiceError(listed, host);
      const match = resolveConnectionRef(listed.value, ref);
      if (!match) {
        process.stderr.write(unresolvedConnectionRef(listed.value, ref));
        process.exit(EXIT_INVALID_INPUT);
      }
      if (opts.asItself === true && opts.asOwner === true) {
        process.stderr.write(
          "error: --as-itself and --as-owner are the two answers to one question; pass one of them\n",
        );
        process.exit(EXIT_INVALID_INPUT);
      }
      const platformChange =
        opts.asItself === true
          ? ("as-itself" as const)
          : opts.asOwner === true
            ? ("as-owner" as const)
            : null;
      const ownConnection = match.templateId === DAM_TEMPLATE_ID;
      const switches: KeySwitchChange = {
        on: opts.switchOn,
        off: opts.switchOff,
        allOn: opts.allSwitchesOn === true,
      };
      if (
        (platformChange !== null || changesSwitches(switches)) &&
        !(opts.agent !== undefined && ownConnection)
      ) {
        process.stderr.write(
          "error: --as-itself, --as-owner and the switch flags set how one agent calls the platform; " +
            "pass them with --agent <agent> on the platform's own connection\n",
        );
        process.exit(EXIT_INVALID_INPUT);
      }
      if (platformChange === "as-owner" && changesSwitches(switches)) {
        process.stderr.write(
          "error: the switches are of the agent's own key, and --as-owner takes that key away; pass one of them\n",
        );
        process.exit(EXIT_INVALID_INPUT);
      }
      const switchRefused = refuseSwitchChange(switches);
      if (switchRefused !== null) {
        process.stderr.write(`error: ${switchRefused}\n`);
        process.exit(EXIT_INVALID_INPUT);
      }
      if (opts.agent !== undefined && ownConnection) {
        if (
          hasScopeFlags(opts) ||
          opts.fullAccess === true ||
          hasToolAccessFlags(accessFlags)
        ) {
          process.stderr.write(
            `error: ${match.name} is the platform's own connection: it has neither a scope nor tool access; ` +
              "pass only --as-itself, --as-owner or the switch flags with --agent\n",
          );
          process.exit(EXIT_INVALID_INPUT);
        }
        return scopeGrantPlatformAccess({
          createAgentService: deps.createAgentService,
          trpc,
          host,
          connection: match,
          agentRef: opts.agent,
          change: platformChange,
          switches,
          json,
        });
      }
      const accountKind = grantScopeKindOf(match);
      if (opts.agent !== undefined && accountKind !== undefined) {
        if (hasToolAccessFlags(accessFlags)) {
          process.stderr.write(
            `error: ${match.name} is a GitHub account: an agent's grant of it has a scope, not tool access; ` +
              "pass --account, --repositories, --permissions or --full-access with --agent\n",
          );
          process.exit(EXIT_INVALID_INPUT);
        }
        return scopeGrantGithubAccess({
          createAgentService: deps.createAgentService,
          trpc,
          host,
          connection: match,
          kind: accountKind,
          agentRef: opts.agent,
          flags: opts,
          fullAccess: opts.fullAccess === true,
          json,
        });
      }
      if (opts.agent !== undefined) {
        if (!match.toolAccess) {
          process.stderr.write(
            `error: --agent applies only to an MCP connection, such as a Slack Account, not '${match.name}'\n`,
          );
          process.exit(EXIT_INVALID_INPUT);
        }
        if (hasScopeFlags(opts) || opts.fullAccess === true) {
          process.stderr.write(
            `error: ${match.name} is an MCP connection: it has tool access, not a scope; ` +
              "pass only --read, --write, --tool, --reset-tool, --when and --clear-when with --agent\n",
          );
          process.exit(EXIT_INVALID_INPUT);
        }
        return scopeGrantToolAccess({
          createAgentService: deps.createAgentService,
          trpc,
          host,
          connection: { ...match, toolAccess: match.toolAccess },
          agentRef: opts.agent,
          change: change.value,
          json,
        });
      }
      if (match.toolAccess) {
        return scopeToolMode(trpc, host, match, match.toolAccess, {
          mode,
          other: hasScopeFlags(opts) || opts.fullAccess === true,
          json,
        });
      }
      if (mode !== undefined) {
        process.stderr.write(
          `error: --mode applies only to an MCP connection, such as a Slack Account, not '${match.name}'\n`,
        );
        process.exit(EXIT_INVALID_INPUT);
      }
      const kind = match.isParent ? parentKindOf(match) : scopeKindOf(match);
      if (!kind) {
        process.stderr.write(
          `error: '${match.name}' is not a GitHub sign-in, a GitHub App installation or an MCP connection; ` +
            "only those have a scope or tool access\n",
        );
        process.exit(EXIT_INVALID_INPUT);
      }
      const changes = opts.fullAccess === true || hasScopeFlags(opts);

      if (match.isParent) {
        if (changes) {
          process.stderr.write(
            `error: ${match.name} (${match.id}) is a ${parentLabel(match)}: ` +
              "what it reaches is set for one agent at a time; pass --agent <agent>\n" +
              `hint:\n${grantHint(match)}`,
          );
          process.exit(EXIT_INVALID_INPUT);
        }
        const available = await probe(trpc, match.id, kind);
        exitOnServiceError(available, host);
        return showAccount(
          match,
          kind,
          childrenOf(listed.value, match.id),
          available.value,
          json,
        );
      }

      const account = parentOf(listed.value, match);
      if (changes) {
        process.stderr.write(
          `error: ${match.name} (${match.id}) was made by an earlier release` +
            (account
              ? ` from the ${parentLabel(account)} ${account.name} (${account.id})`
              : "") +
            " and can no longer be changed\n" +
            LEFT_OVER_NOTE +
            (account
              ? `hint: say what one agent reaches through ${account.name}:\n${grantHint(account)}`
              : ""),
        );
        process.exit(EXIT_INVALID_INPUT);
      }
      const available = await probe(trpc, match.id, kind);
      exitOnServiceError(available, host);
      return showLeftOver(match, kind, account, available.value, json);
    });
}

const LEFT_OVER_NOTE =
  "  The platform turns it into a grant of its sign-in or installation, with the same scope,\n" +
  "  for each agent that holds it.\n";

async function scopeToolMode(
  trpc: TrpcClient,
  host: string,
  match: ConnectionView,
  toolAccess: ConnectionToolAccess,
  opts: { mode: ToolMode | undefined; other: boolean; json: boolean },
): Promise<never> {
  const offered = toolAccess.modes.join("|");
  if (opts.other) {
    process.stderr.write(
      `error: ${match.name} is an MCP connection: it has a tool mode, not a scope; pass --mode ${offered} and no other flag\n`,
    );
    process.exit(EXIT_INVALID_INPUT);
  }
  const mode = opts.mode ?? toolAccess.mode;
  if (!toolAccess.modes.includes(mode)) {
    process.stderr.write(
      `error: ${match.name} offers only --mode ${offered}` +
        (toolAccess.modes.length === 1
          ? ": it is an MCP server with no auth, whose requests the gateway does not read\n"
          : "\n"),
    );
    process.exit(EXIT_INVALID_INPUT);
  }
  const changes = opts.mode !== undefined;
  if (changes) {
    const res = await trpcCall(async () => {
      await trpc.connections.setToolMode.mutate({ id: match.id, mode });
    });
    exitOnServiceError(res, host);
  }
  if (opts.json) {
    return writeStdoutAndExit(
      `${JSON.stringify({ ...(changes ? { ok: true } : {}), id: match.id, name: match.name, kind: "tool-mode", toolAccess: { ...toolAccess, mode } })}\n`,
      EXIT_SUCCESS,
    );
  }
  process.stderr.write(toolModeNote(match.name, toolAccess, mode));
  return writeStdoutAndExit(
    `${changes ? "✓ Set " : ""}${match.name} (${match.id}): ${formatToolMode(mode)}\n`,
    EXIT_SUCCESS,
  );
}

function probe(
  trpc: TrpcClient,
  id: string,
  kind: ScopeKind,
): Promise<Result<Available, TransportError | AuthRequiredError>> {
  return kind === "github-user-token"
    ? trpcCall(() =>
        trpc.connections.probeGitHubUserTokenForConnection.mutate({
          connectionId: id,
        }),
      )
    : trpcCall(() =>
        trpc.connections.probeGitHubAppInstallationForConnection.mutate({
          connectionId: id,
        }),
      );
}

/* UNIT_BOUNDARY_DESCRIPTION: shows a connection that an earlier release made from a GitHub sign-in or installation: its scope and what its account reaches. Nothing changes it any more. */
function showLeftOver(
  view: ConnectionView,
  kind: ScopeKind,
  account: ConnectionView | undefined,
  available: Available,
  json: boolean,
): Promise<never> {
  const scope = scopeOf(view);
  if (json) {
    return writeStdoutAndExit(
      `${JSON.stringify({ id: view.id, name: view.name, kind, scope, ...(view.parentId ? { parentId: view.parentId } : {}), available })}\n`,
      EXIT_SUCCESS,
    );
  }
  const lines = [
    `${view.name} (${view.id}): ${formatScope(scope, kind)}`,
    ...(account
      ? [
          `Made from the ${parentLabel(account)} ${account.name} (${account.id}) by an earlier release.`,
        ]
      : []),
    "",
    ...reachLines(available),
  ];
  process.stderr.write(
    `note: this connection can no longer be changed.\n${LEFT_OVER_NOTE}`,
  );
  return writeStdoutAndExit(`${lines.join("\n")}\n`, EXIT_SUCCESS);
}

/* UNIT_BOUNDARY_DESCRIPTION: shows a GitHub sign-in or App installation: what it reaches, and the connections an earlier release made from it that are not grants yet. What one Agent reaches through it is shown with --agent. */
function showAccount(
  account: ConnectionView,
  kind: ScopeKind,
  leftOver: readonly ConnectionView[],
  available: Available,
  json: boolean,
): Promise<never> {
  if (json) {
    const connections = leftOver.map((c) => ({
      id: c.id,
      name: c.name,
      scope: scopeOf(c),
    }));
    return writeStdoutAndExit(
      `${JSON.stringify({ id: account.id, name: account.name, kind, isParent: true, connections, available })}\n`,
      EXIT_SUCCESS,
    );
  }
  const lines = [
    `${account.name} (${account.id}): ${parentLabel(account)}`,
    ...(leftOver.length > 0
      ? [
          "Connections an earlier release made from it, each becoming a grant:",
          ...leftOver.map(
            (c) =>
              `  ${c.name} (${c.id}): ${formatScope(scopeOf(c), scopeKindOf(c) ?? kind)}`,
          ),
        ]
      : []),
    "",
    "It reaches:",
    ...reachLines(available),
  ];
  process.stderr.write(
    `hint: say what one agent reaches through it:\n${grantHint(account)}`,
  );
  return writeStdoutAndExit(`${lines.join("\n")}\n`, EXIT_SUCCESS);
}
