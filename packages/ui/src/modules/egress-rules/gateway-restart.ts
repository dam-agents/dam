import {
  gatewayRestartImpact,
  promotedHosts,
  type PromotionRule,
} from "api-server-api";

import type { DialogSlice } from "../platform/store/dialog.js";
import { fetchEgressRulesForAgent } from "./api/queries.js";
import {
  AGENT_KEEPS_RUNNING,
  describeWebSearchControlRestart,
  GATEWAY_RESTART_TITLE,
} from "./gateway-restart-copy.js";
import { splitHostPort } from "./host-port.js";

type ShowConfirm = DialogSlice["showConfirm"];

interface StagedGatewayRestart {
  promoted: string[];
  demoted: string[];
  reapplied: string[];
  demotedByRemovals: string[];
  willRestart: boolean;
}

export function toPromotionRule(rule: {
  host: string;
  method: string;
  pathPattern: string;
}): PromotionRule {
  return {
    ...splitHostPort(rule.host.trim()),
    method: rule.method,
    pathPattern: rule.pathPattern.trim(),
    source: "manual",
  };
}

export function stagedGatewayRestart(input: {
  current: readonly (PromotionRule & { id: string })[];
  adds?: readonly PromotionRule[];
  removeIds?: readonly string[];
}): StagedGatewayRestart {
  const removeIds = input.removeIds ?? [];
  const afterDeletes = gatewayRestartImpact({
    current: input.current,
    removeIds,
  });
  const afterAll = gatewayRestartImpact({
    current: input.current,
    removeIds,
    adds: input.adds ?? [],
  });
  const stillDemoted = new Set(afterAll.demoted);
  return {
    promoted: afterAll.promoted,
    demoted: afterAll.demoted,
    reapplied: afterDeletes.demoted.filter((h) => !stillDemoted.has(h)),
    demotedByRemovals: afterDeletes.demoted,
    willRestart: afterAll.willRestart || afterDeletes.willRestart,
  };
}

export function describeGatewayRestart(impact: StagedGatewayRestart): string {
  const clauses = [
    impact.promoted.length > 0 &&
      `start inspecting requests to ${formatHosts(impact.promoted)}`,
    impact.demoted.length > 0 &&
      `stop inspecting requests to ${formatHosts(impact.demoted)}`,
    impact.reapplied.length > 0 &&
      `rebuild request inspection for ${formatHosts(impact.reapplied)}`,
  ].filter((c): c is string => c !== false);
  const rolls =
    impact.promoted.length +
    impact.demoted.length +
    impact.reapplied.length * 2;
  const timing =
    rolls > 1 ? "restarts more than once (~5–15s each)" : "restarts (~5–15s)";
  if (clauses.length === 0) {
    return `Network access ${timing}. ${AGENT_KEEPS_RUNNING}`;
  }
  return `Network access ${timing} to ${joinClauses(clauses)}. ${AGENT_KEEPS_RUNNING}`;
}

export async function confirmWebSearchControlRestart(
  showConfirm: ShowConfirm,
  on: boolean,
  storedRuleLabel?: string,
): Promise<boolean> {
  try {
    return await showConfirm(
      describeWebSearchControlRestart(on, storedRuleLabel),
      GATEWAY_RESTART_TITLE,
      { confirmLabel: on ? "Turn on & restart" : "Turn off & restart" },
    );
  } catch {
    return false;
  }
}

/** UNIT_BOUNDARY_DESCRIPTION: a question a change asks whether or not it restarts network access. When it also restarts, the restart's words follow it in the same dialog, so the person answers once. */
export interface ConfirmFirst {
  title: string;
  message: string;
  confirmLabel: string;
}

async function confirmGatewayRestart(
  showConfirm: ShowConfirm,
  impact: StagedGatewayRestart | null,
  confirmLabel: string,
  first?: ConfirmFirst,
): Promise<boolean> {
  const restarts = impact?.willRestart === true;
  if (!restarts && !first) return true;
  const restart = restarts ? describeGatewayRestart(impact) : null;
  try {
    if (!first)
      return await showConfirm(restart, GATEWAY_RESTART_TITLE, {
        confirmLabel,
      });
    return await showConfirm(
      restart ? `${first.message} ${restart}` : first.message,
      first.title,
      {
        kind: "destructive",
        confirmLabel: restart ? confirmLabel : first.confirmLabel,
      },
    );
  } catch {
    return false;
  }
}

export async function confirmStagedGatewayRestart(
  showConfirm: ShowConfirm,
  agentId: string,
  staged: {
    adds?: readonly PromotionRule[];
    removeIds?: readonly string[];
    /* UNIT_BOUNDARY_DESCRIPTION: other Agents that get the same added rules, whose network access may restart too. */
    addsAlsoFor?: readonly string[];
  },
  confirmLabel: string,
  first?: ConfirmFirst,
): Promise<boolean> {
  const adds = staged.adds ?? [];
  const removeIds = staged.removeIds ?? [];
  if (removeIds.length === 0 && promotedHosts(adds).length === 0)
    return confirmGatewayRestart(showConfirm, null, confirmLabel, first);
  try {
    const impacts = await Promise.all(
      [agentId, ...(staged.addsAlsoFor ?? [])].map(async (id) =>
        stagedGatewayRestart({
          current: await fetchEgressRulesForAgent(id),
          adds,
          removeIds,
        }),
      ),
    );
    return await confirmGatewayRestart(
      showConfirm,
      impacts.find((impact) => impact.willRestart) ?? null,
      confirmLabel,
      first,
    );
  } catch {
    return false;
  }
}

function formatHosts(hosts: readonly string[]): string {
  if (hosts.length <= 2) return hosts.join(" and ");
  return `${hosts.slice(0, -1).join(", ")} and ${hosts[hosts.length - 1]}`;
}

function joinClauses(clauses: readonly string[]): string {
  if (clauses.length <= 2) return clauses.join(", and ");
  return `${clauses.slice(0, -1).join(", ")}, and ${clauses[clauses.length - 1]}`;
}
