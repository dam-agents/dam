import type { ProcedureType } from "@trpc/server";

import type { Principal } from "./principals.js";
import type { AccountId } from "./resources.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: What a procedure names as the resource its one
 * permission applies to, and what the enforcement point allows the request
 * once it has decided. A procedure acts on one Agent, named directly or
 * through records that belong to it; across the Agents the caller reaches;
 * on the caller's account; or on the install. The server reads which Agent a
 * record belongs to from the record, never from the request. `holder` is
 * what holds the Agent a call names, where renaming and deleting that Agent
 * are decided: its parent for a sub-agent, else its account, so no Agent is
 * ever decided on itself for them.
 */
export type AgentRef =
  | { kind: "agent"; agentId: string }
  | { kind: "schedules"; scheduleIds: readonly string[] }
  | { kind: "egressRule"; ruleId: string }
  | { kind: "environment"; environmentId: string }
  | { kind: "approvals"; approvalIds: readonly string[] }
  | { kind: "artifact"; artifactId: string };

export function agentRef(agentId: string | undefined): AgentRef | null {
  return agentId === undefined ? null : { kind: "agent", agentId };
}

export type Target =
  | { on: "agent"; agent: AgentRef }
  | { on: "holder"; agentId: string }
  | { on: "agents" }
  | { on: "account" }
  | { on: "install" };

export type TargetKind = Target["on"];

export interface Call {
  path: string;
  type: ProcedureType;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: what a request was allowed, which every service
 * of the request is made for. `actor` is who acts; `account` is whose data,
 * budget and Connections are used; `agents` are the Agents of that account
 * the request reaches: every one (`*`) for a role held on the account, else
 * only those the call named, or those the caller holds a role on. No
 * principal is ever turned into another: an editor's change is the editor's,
 * made on the owner's account. A user's key never reaches a Restricted
 * Agent, so where its role reaches every Agent, `agents` lists the others
 * and `withheld` names the Restricted Agents it leaves out, for a service
 * that keeps the whole account in view, such as the owner's own artifacts.
 */
export interface RequestAccess {
  actor: Principal;
  account: AccountId;
  agents: "*" | readonly string[];
  withheld?: readonly string[];
}

export function reachesAgent(access: RequestAccess, agentId: string): boolean {
  return access.agents === "*" || access.agents.includes(agentId);
}

/* UNIT_BOUNDARY_DESCRIPTION: the Agents a request reaches, as the scope of a service that keeps the whole account in view: every one (`*`) when its role is held on the account, even if a user's key leaves its Restricted Agents out, which `withheld` then names. */
export function accountWideAgents(
  access: RequestAccess,
): "*" | readonly string[] {
  return access.withheld !== undefined ? "*" : access.agents;
}

/* UNIT_BOUNDARY_DESCRIPTION: the Agent that acts in a request, when an Agent acts: what it writes is attributed to it, not to its owner. */
export function actingAgentOf(access: RequestAccess): string | undefined {
  return access.actor.kind === "agent" ? access.actor.id : undefined;
}
