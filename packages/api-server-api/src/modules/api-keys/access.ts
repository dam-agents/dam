import type { z } from "zod";

import { ALL_SCOPES, type accessEntrySchema } from "./schemas.js";
import type { Scope } from "./types.js";

/* UNIT_BOUNDARY_DESCRIPTION: One thing a principal may do: an area of the API, an action in it, and the Agents it reaches. A principal holds a list of them, and they add up. Reading an area comes with operating or managing it; operating and managing are separate. A scope is the name of one area and action, so a key made of scopes and one agent binding holds one entry for each scope, each with the binding as its reach. */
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
    .filter((entry) => covers(entry, need))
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

export function scopesThatAllow(need: AccessNeed): Scope[] {
  return ALL_SCOPES.filter((scope) => covers(NEED_OF_SCOPE[scope], need));
}

export function scopeOf(need: AccessNeed): Scope {
  return `${need.area}:${need.action}` as Scope;
}

/* UNIT_BOUNDARY_DESCRIPTION: The Agents a principal reaches whatever it does: for each area and action it holds, the Agents its entries for it reach together, and of those the ones every area and action shares. It is what a part of the API that states no area and action may let the principal reach: never more than its narrowest action. */
export function narrowestReach(
  access: readonly AccessEntry[],
): readonly string[] | "*" {
  if (access.length === 0) return [];
  const perNeed = [...new Set(access.map(scopeOf))].map(
    (scope) => reachOf(access, NEED_OF_SCOPE[scope])!,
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
