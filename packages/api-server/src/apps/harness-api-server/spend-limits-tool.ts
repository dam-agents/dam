import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  formatSpendAmount,
  type SpendBinding,
  type SpendBindingKind,
  type SpendStatus,
} from "api-server-api";
import { json, run } from "../../core/mcp-tool-result.js";

const DESCRIPTION = `Read the spend limits that apply to your model calls today, what you spent today and what is left. The platform measures the spend of each model call itself, in your gateway. A day is one UTC day, and limits reset at resetsAt. Amounts are US dollars, "subscription value" (what calls on a Claude subscription would cost at Anthropic's API prices), or Bobcoins. Your agent limit, your owner's limit for all agents and the ceiling count only US dollars. A Connection limit counts that Connection's unit, for your calls ("connection") or for the calls of all your owner's agents ("owner-connection"), sub-agents included. Several limits can count the same call; the one with the least left stops it first, and stopsFirst names that limit for each of your providers and for your paid spend across providers. When a limit or the ceiling is "reached", the platform refuses the model calls that it counts, does not run your schedules and does not start your sub-agents until the day ends; your owner can continue a limit, but not the ceiling. The ceiling is the platform operator's maximum for your owner. When you are a sub-agent, the limits of your parent are listed too, with your parent's id in their scope: they count your calls together with your parent's and those of its other sub-agents, so you stop at them as at your own. You cannot set, clear or continue a limit that counts your calls. On your own sub-agent you set and clear a daily limit with \`dam spend limit\`, no higher than your own.`;

const PARENTS_NAMES = {
  agent: "your parent's agent limit",
  connection: "your parent's limit on this provider",
} as const;

/* UNIT_BOUNDARY_DESCRIPTION: the name the reading Agent is given for the limit that stops it first. A limit set on another Agent is its parent's, which counts a sub-agent's calls too; every other limit is named as the Agent's own or its owner's. */
function stopsFirstName(
  status: SpendStatus,
  agentId: string,
  first: SpendBinding["stopsFirst"],
): string {
  const scope = status.limits.find(
    (limit) => limit.id === first.limitId,
  )?.scope;
  return scope !== undefined &&
    (scope.kind === "agent" || scope.kind === "connection") &&
    scope.agentId !== agentId
    ? PARENTS_NAMES[scope.kind]
    : BINDING_NAMES[first.kind];
}

const BINDING_NAMES: Readonly<Record<SpendBindingKind, string>> = {
  agent: "your agent limit",
  owner: "your owner's limit for all agents",
  connection: "your limit on this provider",
  "owner-connection": "your owner's limit for all agents on this provider",
  ceiling: "the spend ceiling",
};

function readable(status: SpendStatus, agentId: string) {
  return {
    day: status.day,
    resetsAt: status.resetsAt,
    limits: status.limits.map((limit) => ({
      scope: limit.scope,
      limit: formatSpendAmount(limit.amountMicros, limit.unit),
      extensions: limit.extensions,
      effective: formatSpendAmount(limit.effectiveMicros, limit.unit),
      spent: formatSpendAmount(limit.spentMicros, limit.unit),
      left: formatSpendAmount(limit.leftMicros, limit.unit),
      state: limit.state,
    })),
    ceiling: status.ceiling && {
      ceiling: formatSpendAmount(status.ceiling.amountMicros, "usd"),
      spent: formatSpendAmount(status.ceiling.spentMicros, "usd"),
      left: formatSpendAmount(
        Math.max(0, status.ceiling.amountMicros - status.ceiling.spentMicros),
        "usd",
      ),
      state: status.ceiling.state,
    },
    stopsFirst: status.binding.map((binding) => ({
      provider: binding.connectionName ?? "all paid providers",
      limit: stopsFirstName(status, agentId, binding.stopsFirst),
      left: formatSpendAmount(binding.leftMicros, binding.unit),
    })),
    spentToday: status.spent.map((total) => ({
      spent: formatSpendAmount(total.costMicros, total.unit),
      estimatedCalls: total.estimatedCalls,
    })),
  };
}

export function registerSpendLimitsTool(
  server: McpServer,
  deps: { agentId: string; status: () => Promise<SpendStatus> },
): void {
  server.tool("describe_spend_limits", DESCRIPTION, {}, () =>
    run(async () => json(readable(await deps.status(), deps.agentId))),
  );
}
