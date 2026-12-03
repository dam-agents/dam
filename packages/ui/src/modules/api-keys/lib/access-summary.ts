import { type AccessEntry, sameReach, scopeOf } from "api-server-api";

type Reach = AccessEntry["reach"];

const reachLabel = (reach: Reach): string =>
  reach === "all"
    ? "all owned agents"
    : `${reach.length} agent${reach.length === 1 ? "" : "s"}`;

/* UNIT_BOUNDARY_DESCRIPTION: one line that says what an API key may do: its scopes and the agents they reach. Scopes that reach the same agents are named together, so a key whose scopes all share one reach reads as its scopes and one count of agents. An entry that names Agent Permissions reads as its scope with those permissions alone, so it never reads as the whole scope. */
export function accessSummary(access: readonly AccessEntry[]): string {
  const groups: { reach: Reach; scopes: string[] }[] = [];
  for (const entry of access) {
    const scope = entry.permissions
      ? `${scopeOf(entry)} (${entry.permissions.join(", ")} only)`
      : scopeOf(entry);
    const group = groups.find((g) => sameReach(g.reach, entry.reach));
    if (group) group.scopes.push(scope);
    else groups.push({ reach: entry.reach, scopes: [scope] });
  }
  return groups
    .map((g) => `${g.scopes.join(", ")} · ${reachLabel(g.reach)}`)
    .join("; ");
}
