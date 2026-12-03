import { entryLabel, sameReach, type AccessEntry } from "api-server-api";

type Reach = AccessEntry["reach"];

function sharedReach(access: readonly AccessEntry[]): Reach | null {
  const [first, ...rest] = access;
  if (first === undefined) return null;
  return rest.every((entry) => sameReach(entry.reach, first.reach))
    ? first.reach
    : null;
}

/* UNIT_BOUNDARY_DESCRIPTION: what a key may do, as the token commands print it. A key whose entries share one reach reads as its scopes and one set of agents, as every key did before entries; an Agent's own key, or any key whose entries differ in reach, reads scope by scope. */
export function accessLines(access: readonly AccessEntry[]): string[] {
  const agents = (reach: Reach) =>
    reach === "all" ? "all owned agents" : reach.join(", ");
  const shared = sharedReach(access);
  if (shared !== null)
    return [
      `scopes: ${access.map(entryLabel).join(", ")}`,
      `agents: ${agents(shared)}`,
    ];
  return access.map((entry) => `${entryLabel(entry)}: ${agents(entry.reach)}`);
}

export function accessColumns(access: readonly AccessEntry[]): string {
  const agents = (reach: Reach) => (reach === "all" ? "*" : reach.join(","));
  const shared = sharedReach(access);
  if (shared !== null || access.length === 0)
    return `[${access.map(entryLabel).join(",")}]\tagents=${shared === null ? "" : agents(shared)}`;
  const each = access.map(
    (entry) => `${entryLabel(entry)}=${agents(entry.reach)}`,
  );
  return `[${each.join(" ")}]\tagents=per-scope`;
}
