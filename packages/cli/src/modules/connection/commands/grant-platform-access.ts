import {
  ALL_KEY_SWITCH_IDS,
  DEFAULT_KEY_SWITCH_IDS,
  KEY_SWITCHES,
  platformOwnScope,
  type ConnectionView,
  type GrantScope,
  type KeySwitch,
} from "api-server-api";
import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { readBackWarning } from "./connect-account.js";
import { readAgentGrants } from "./resolve-agent-connections.js";

export type PlatformAccessChange = "as-itself" | "as-owner";

/* UNIT_BOUNDARY_DESCRIPTION: the switches of the Agent's own key a command grants and takes away, by id, and whether it grants every one. */
export interface KeySwitchChange {
  on: readonly string[];
  off: readonly string[];
  allOn: boolean;
}

export const NO_SWITCH_CHANGE: KeySwitchChange = {
  on: [],
  off: [],
  allOn: false,
};

export const changesSwitches = (change: KeySwitchChange): boolean =>
  change.allOn || change.on.length > 0 || change.off.length > 0;

const SWITCH_IDS = ALL_KEY_SWITCH_IDS;

/* UNIT_BOUNDARY_DESCRIPTION: why a switch change cannot be sent: an id no switch has, or one turned both on and off. Null when it can. */
export function refuseSwitchChange(change: KeySwitchChange): string | null {
  const unknown = [...change.on, ...change.off].find(
    (id) => !SWITCH_IDS.includes(id),
  );
  if (unknown !== undefined)
    return `no switch is called "${unknown}"; the switches are ${SWITCH_IDS.join(", ")}`;
  const both = change.on.find((id) => change.off.includes(id));
  if (both !== undefined)
    return `--switch-on and --switch-off both name "${both}"; pass it to one of them`;
  if (change.allOn && change.off.length > 0)
    return "--all-switches-on turns every switch on; leave out --switch-off";
  return null;
}

/* UNIT_BOUNDARY_DESCRIPTION: the switches a grant gives the Agent's key, by id: for a grant of an Agent that acts as its owner, those of a new grant, since a change makes it act as itself as a new grant does. */
const grantedIn = (scope: GrantScope | null): Set<string> =>
  new Set(scope?.kind === "platform" ? scope.switches : DEFAULT_KEY_SWITCH_IDS);

/* UNIT_BOUNDARY_DESCRIPTION: the scope a switch change leaves the grant with: the one list of switches granted, from what it gives now, in the table's order. */
export function scopeAfterSwitches(
  current: GrantScope | null,
  change: KeySwitchChange,
): GrantScope {
  const on = change.allOn ? new Set(SWITCH_IDS) : grantedIn(current);
  for (const id of change.on) on.add(id);
  for (const id of change.off) on.delete(id);
  return {
    ...platformOwnScope(),
    switches: SWITCH_IDS.filter((id) => on.has(id)),
  };
}

function describe(agent: string, scope: GrantScope | null): string {
  if (scope === null)
    return `${agent} acts as you: it can do on the platform whatever you can`;
  const granted = grantedIn(scope);
  const off = KEY_SWITCHES.filter((s) => !granted.has(s.id)).length;
  return off === 0
    ? `${agent} acts as itself, with a key of its own: every switch is on`
    : `${agent} acts as itself, with a key of its own: ${off} of ${KEY_SWITCHES.length} switches are off`;
}

/* UNIT_BOUNDARY_DESCRIPTION: one line per switch of the key, grouped by where it acts, on where the grant lists it. Reading is always on and has no line. */
function switchLines(scope: GrantScope): string {
  const granted = grantedIn(scope);
  const width = Math.max(...SWITCH_IDS.map((id) => id.length));
  const line = (s: KeySwitch) =>
    `    ${granted.has(s.id) ? "on " : "off"}  ${s.id.padEnd(width)}  ${s.label}\n`;
  const side = (title: string, which: KeySwitch["side"]) =>
    `  ${title}\n${KEY_SWITCHES.filter((s) => s.side === which)
      .map(line)
      .join("")}`;
  return (
    side("On itself:", "itself") +
    side("On its sub-agents:", "subAgents") +
    "  Reading is always on.\n"
  );
}

/** UNIT_BOUNDARY_DESCRIPTION: shows or sets one Agent's own scope on the platform Connection it holds: whether it calls the platform as itself, with an API key of its own, or as its owner, with the Connection's own key; and, as itself, which switches of its key are on. A switch change keeps every switch it does not name, and makes an Agent that acts as its owner act as itself, starting from a new grant's switches. The server lets only a signed-in owner set it, so the same command run by an Agent is refused there. */
export async function scopeGrantPlatformAccess(deps: {
  createAgentService: (host: string) => AgentService;
  trpc: TrpcClient;
  host: string;
  connection: ConnectionView;
  agentRef: string;
  change: PlatformAccessChange | null;
  switches: KeySwitchChange;
  json: boolean;
}): Promise<never> {
  const { trpc, host, connection, json } = deps;
  const switching = changesSwitches(deps.switches);
  const change = switching ? ("as-itself" as const) : deps.change;
  const agent = await resolveAgentOrExit(
    deps.createAgentService(host),
    deps.agentRef,
    host,
  );
  const stored = async (): Promise<GrantScope | null | undefined> => {
    const grants = await readAgentGrants(trpc, agent.id);
    exitOnServiceError(grants, host);
    const grant = grants.value.find((g) => g.connectionId === connection.id);
    return grant === undefined ? undefined : (grant.scope ?? null);
  };
  const current = await stored();
  if (current === undefined) {
    process.stderr.write(
      `error: ${agent.name} does not hold ${connection.name}\n` +
        `hint: grant it with \`dam connection grant ${agent.name} --connection ${connection.name}\`\n`,
    );
    process.exit(EXIT_INVALID_INPUT);
  }

  let access = current;
  if (change) {
    const sent = switching
      ? scopeAfterSwitches(current, deps.switches)
      : change === "as-itself"
        ? (current ?? platformOwnScope())
        : null;
    const res = await trpcCall(async () => {
      await trpc.connections.setGrantScope.mutate({
        agentId: agent.id,
        connectionId: connection.id,
        scope: sent,
      });
    });
    exitOnServiceError(res, host);
    const read = await stored();
    if (read === undefined)
      process.stderr.write(
        readBackWarning(
          connection.name,
          "its grant to the agent was not found",
          "changing",
        ),
      );
    access = read === undefined ? sent : read;
  }

  if (json) {
    return writeStdoutAndExit(
      `${JSON.stringify({ ...(change ? { ok: true } : {}), id: connection.id, name: connection.name, kind: "grant-scope", agentId: agent.id, agentName: agent.name, scope: access })}\n`,
      EXIT_SUCCESS,
    );
  }
  if (!change) {
    process.stderr.write(
      access === null
        ? `hint: \`dam connection scope ${connection.name} --agent ${agent.name} --as-itself\` ` +
            "makes it call the platform as itself, and `--as-owner` as you\n"
        : `hint: \`dam connection scope ${connection.name} --agent ${agent.name} --switch-off <switch>\` ` +
            "switches off what its key may do, `--switch-on <switch>` back on\n",
    );
  }
  return writeStdoutAndExit(
    `${change ? "✓ Set " : ""}${connection.name} (${connection.id}): ${describe(agent.name, access)}\n` +
      (access === null ? "" : switchLines(access)),
    EXIT_SUCCESS,
  );
}
