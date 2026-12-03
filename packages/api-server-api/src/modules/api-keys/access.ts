import type { z } from "zod";

import { ALL_SCOPES, type accessEntrySchema } from "./schemas.js";
import type { AgentPermission } from "../agents/permissions.js";
import type { Scope } from "./types.js";

/* UNIT_BOUNDARY_DESCRIPTION: One thing a principal may do: an area of the API, an action in it, and the Agents it reaches. A principal holds a list of them, and they add up. Reading an area comes with operating or managing it; operating and managing are separate. A scope is the name of one area and action, so a key made of scopes and one agent binding holds one entry for each scope, each with the binding as its reach. An entry that manages Agents may name Agent Permissions. It then stands for those permissions alone, on the Agents it reaches: it answers the Agent Permission check of a change to one Agent's own resource, and no need for an area and an action. */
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
): AccessReach | null {
  const reaches = access
    .filter((entry) => entry.permissions === undefined && covers(entry, need))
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
): boolean {
  const reach = reachOf(access, need);
  return reach === "all" || (reach !== null && reach.includes(agentId));
}

export function namesPermissions(access: readonly AccessEntry[]): boolean {
  return access.some((entry) => entry.permissions !== undefined);
}

/* UNIT_BOUNDARY_DESCRIPTION: Whether a principal's entries name this Agent Permission for this Agent. Only an entry that names permissions answers, so a key that manages a named list of Agents, with no permissions named, changes none of their resources by it. */
export function permitsOnAgent(
  access: readonly AccessEntry[],
  permission: AgentPermission,
  agentId: string,
): boolean {
  return access.some(
    (entry) =>
      entry.permissions?.includes(permission) === true &&
      (entry.reach === "all" || entry.reach.includes(agentId)),
  );
}

export function scopesThatAllow(need: AccessNeed): Scope[] {
  return ALL_SCOPES.filter((scope) => covers(NEED_OF_SCOPE[scope], need));
}

export function scopeOf(need: AccessNeed): Scope {
  return `${need.area}:${need.action}` as Scope;
}

/* UNIT_BOUNDARY_DESCRIPTION: What an entry lets its holder do, as the app and the CLI print it: its scope, and for an entry that names Agent Permissions, those permissions in brackets. It holds no space and no comma, so it stays one word in the lists both print. */
export function entryLabel(entry: AccessEntry): string {
  const scope = scopeOf(entry);
  return entry.permissions === undefined
    ? scope
    : `${scope}[${entry.permissions.join("+")}]`;
}

/* UNIT_BOUNDARY_DESCRIPTION: The Agents a principal reaches whatever it does: for each area and action it holds, the Agents its entries for it reach together, and of those the ones every area and action shares. It is what a part of the API that states no area and action may let the principal reach: never more than its narrowest action. */
export function narrowestReach(
  access: readonly AccessEntry[],
): readonly string[] | "*" {
  const whole = access.filter((entry) => entry.permissions === undefined);
  if (whole.length === 0) return [];
  const perNeed = [...new Set(whole.map(scopeOf))].map((scope) =>
    reachOf(access, NEED_OF_SCOPE[scope])!,
  );
  const named = perNeed.filter((reach) => reach !== "all");
  const [first, ...rest] = named;
  if (first === undefined) return "*";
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
