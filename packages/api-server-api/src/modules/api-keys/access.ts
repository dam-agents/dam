import { ALL_SCOPES } from "./schemas.js";
import type { Scope } from "./types.js";

export type AccessArea = "agents" | "credentials" | "satellites";
export type AccessAction = "read" | "operate" | "manage" | "serve";
type AccessReach = "all" | readonly string[];

export interface AccessNeed {
  area: AccessArea;
  action: AccessAction;
}

/* UNIT_BOUNDARY_DESCRIPTION: One thing a principal may do: an area of the API, an action in it, and the Agents it reaches. A principal holds a list of them, and they add up. Reading an area comes with operating or managing it; operating and managing are separate. A scope is the name of one area and action, so a key made of scopes and one agent binding holds one entry for each scope, each with the binding as its reach. */
export interface AccessEntry extends AccessNeed {
  reach: AccessReach;
}

interface ScopedPrincipal {
  scopes: readonly Scope[];
  agentIds: readonly string[] | "*";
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

export function accessOf(principal: ScopedPrincipal): AccessEntry[] {
  const reach = principal.agentIds === "*" ? "all" : principal.agentIds;
  return principal.scopes.map((scope) => ({ ...NEED_OF_SCOPE[scope], reach }));
}

function reachOf(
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
