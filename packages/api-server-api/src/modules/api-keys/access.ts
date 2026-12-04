import type { z } from "zod";

import { ALL_SCOPES, type accessEntrySchema } from "./schemas.js";
import type { AgentPermission } from "../agents/permissions.js";
import type { Scope } from "./types.js";

/* UNIT_BOUNDARY_DESCRIPTION: One thing a principal may do: an area of the API, an action in it, and the Agents it reaches. A principal holds a list of them, and they add up. Reading an area comes with operating or managing it; operating and managing are separate. A scope is the name of one area and action, so a key made of scopes and one agent binding holds one entry for each scope, each with the binding as its reach. An entry on Agents may name Agent Permissions. It then gives its action for those permissions alone, and only to a procedure, a relay or a route that acts on one Agent and declares one of them: it gives nothing across Agents and no other action. An entry that names none gives every permission on its reach. */
export type AccessEntry = z.infer<typeof accessEntrySchema>;
export type AccessArea = AccessEntry["area"];
export type AccessAction = AccessEntry["action"];
export type AccessReach = AccessEntry["reach"];
export type AccessNeed = Pick<AccessEntry, "area" | "action">;

interface Principal {
  scopes: readonly Scope[];
  agentIds: readonly string[] | "*";
  access?: readonly AccessEntry[];
}

const NEED_OF_SCOPE: Record<Scope, AccessNeed> = {
  "agents:read": { area: "agents", action: "read" },
  "agents:operate": { area: "agents", action: "operate" },
  "agents:manage": { area: "agents", action: "manage" },
  "credentials:read": { area: "credentials", action: "read" },
  "credentials:manage": { area: "credentials", action: "manage" },
  "satellites:serve": { area: "satellites", action: "serve" },
};

function covers(held: AccessNeed, need: AccessNeed): boolean {
  if (held.area !== need.area) return false;
  if (held.action === need.action) return true;
  return need.action === "read" && held.action !== "serve";
}

/* UNIT_BOUNDARY_DESCRIPTION: The act a need is asked for: on one Agent, with the Agent Permission the procedure declares, or null when it declares none. A need with no act is asked across Agents, or by a route to one Agent that carries calls of more than one permission. A relay or a route that carries the calls of one permission asks with that permission. */
export interface AgentAct {
  permission: AgentPermission | null;
}

function gives(entry: AccessEntry, need: AccessNeed, act?: AgentAct): boolean {
  if (entry.permissions === undefined) return covers(entry, need);
  return (
    entry.area === need.area &&
    entry.action === need.action &&
    act !== undefined &&
    act.permission !== null &&
    entry.permissions.includes(act.permission)
  );
}

export function accessOfScopes(
  scopes: readonly Scope[],
  agentIds: readonly string[] | "*",
): AccessEntry[] {
  const reach = reachOfBinding(agentIds);
  return scopes.map((scope) => ({ ...NEED_OF_SCOPE[scope], reach }));
}

export function accessOf(principal: Principal): readonly AccessEntry[] {
  return (
    principal.access ?? accessOfScopes(principal.scopes, principal.agentIds)
  );
}

export function reachOf(
  access: readonly AccessEntry[],
  need: AccessNeed,
  act?: AgentAct,
): AccessReach | null {
  const reaches = access
    .filter((entry) => gives(entry, need, act))
    .map((entry) => entry.reach);
  if (reaches.length === 0) return null;
  if (reaches.includes("all")) return "all";
  return [...new Set(reaches.flat())];
}

export function allows(
  access: readonly AccessEntry[],
  need: AccessNeed,
): boolean {
  return reachOf(access, need) !== null;
}

export function allowsOnAgent(
  access: readonly AccessEntry[],
  need: AccessNeed,
  agentId: string,
  act?: AgentAct,
): boolean {
  const reach = reachOf(access, need, act);
  return reach === "all" || (reach !== null && reach.includes(agentId));
}

/* UNIT_BOUNDARY_DESCRIPTION: Whether a principal holds an action at all, also through an entry that names permissions. A route to one Agent asks it first, to tell a key that never does this from one that does it on other Agents. */
export function holdsAction(
  access: readonly AccessEntry[],
  need: AccessNeed,
): boolean {
  return access.some((entry) =>
    entry.permissions === undefined
      ? covers(entry, need)
      : entry.area === need.area && entry.action === need.action,
  );
}

export function scopesThatAllow(need: AccessNeed): Scope[] {
  return ALL_SCOPES.filter((scope) => covers(NEED_OF_SCOPE[scope], need));
}

export function scopeOf(need: AccessNeed): Scope {
  return `${need.area}:${need.action}` as Scope;
}

/* UNIT_BOUNDARY_DESCRIPTION: The Agents every entry of a principal reaches. It is what a part of the API that states no area and action may let the principal reach: never more than its narrowest entry. An entry that reaches no Agent, as an Agent's key that operates its sub-agents before it has one, narrows nothing; a principal whose every entry reaches no Agent reaches none. */
export function narrowestReach(
  access: readonly AccessEntry[],
): readonly string[] | "*" {
  const giving = access.filter(
    (entry) => entry.reach === "all" || entry.reach.length > 0,
  );
  const named = giving.flatMap((entry) =>
    entry.reach === "all" ? [] : [entry.reach],
  );
  const [first, ...rest] = named;
  if (first === undefined) return giving.length === 0 ? [] : "*";
  return first.filter((id) => rest.every((reach) => reach.includes(id)));
}

export function bindingOf(reach: AccessReach): readonly string[] | "*" {
  return reach === "all" ? "*" : reach;
}

export function reachOfBinding(agentIds: readonly string[] | "*"): AccessReach {
  return agentIds === "*" ? "all" : [...agentIds];
}

export function sameReach(a: AccessReach, b: AccessReach): boolean {
  if (a === "all" || b === "all") return a === b;
  return a.length === b.length && a.every((id) => b.includes(id));
}
