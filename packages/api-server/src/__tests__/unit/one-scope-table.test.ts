// TEST_OVERVIEW: The one table of scopes, before any procedure asks for it. Every procedure that asks for anything today has a planned scope from the table, in planned-scopes.json, and the place it applies: one Agent, across the caller's Agents, or the account. The test holds that the plan changes nobody's access: every API key that can exist today, with its scopes rewritten to the new ones by the rule in scope-migration.json, is let through by exactly the procedures the record of procedure-access.json lets it through today. A scope that would have to be given to two different sets of today's keys is a grouping that changes access, and fails here.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { holds, SCOPES, type Scope } from "api-server-api/scopes";

const read = <T>(name: string): T =>
  JSON.parse(
    readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf-8"),
  ) as T;

const RECORD = read<Record<string, string>>("./procedure-access.json");
const PLANNED = read<
  Record<string, { scope: Scope; on: "agent" | "across" | "account" }>
>("./planned-scopes.json");
const MIGRATION_FILE = fileURLToPath(
  new URL("./scope-migration.json", import.meta.url),
);

/* UNIT_BOUNDARY_DESCRIPTION: the scopes a key can hold today, and the gates of the record by the keys they let through: a gate lets a key through when one of its scopes is enough. */
const TODAY = [
  "agents:read",
  "agents:operate",
  "agents:manage",
  "credentials:read",
  "credentials:manage",
  "satellites:serve",
] as const;
type Today = (typeof TODAY)[number];
const ENOUGH: Record<string, readonly Today[]> = {
  "agents: read": ["agents:read", "agents:operate", "agents:manage"],
  "agents: operate": ["agents:operate"],
  "agents: manage": ["agents:manage"],
  "credentials: read": ["credentials:read", "credentials:manage"],
  "credentials: manage": ["credentials:manage"],
  "satellites: serve": ["satellites:serve"],
};
const PERSON_ONLY = "a signed-in person";
const OPERATOR_ONLY = "a platform operator";

function gateOf(path: string) {
  const gate = RECORD[path]!.split("; ")[0]!;
  const [scope, every] = gate.split(", ");
  return { gate, enough: ENOUGH[scope!], everyAgent: every === "every agent" };
}

const asked = Object.keys(RECORD)
  .filter((path) => gateOf(path).gate !== "anyone")
  .sort();
const forKeys = asked.filter((path) => gateOf(path).enough !== undefined);

/* UNIT_BOUNDARY_DESCRIPTION: the new scopes each of today's scopes is rewritten to: every scope whose procedures that one scope of today was enough for. */
function migration(): Record<Today, Scope[]> {
  const out = Object.fromEntries(TODAY.map((s) => [s, new Set<Scope>()]));
  for (const path of forKeys)
    for (const today of gateOf(path).enough!)
      out[today]!.add(PLANNED[path]!.scope);
  return Object.fromEntries(
    TODAY.map((s) => [s, [...out[s]!].sort()]),
  ) as Record<Today, Scope[]>;
}

const KEYS = Array.from({ length: 2 ** TODAY.length }, (_, mask) =>
  TODAY.filter((_, bit) => (mask & (1 << bit)) !== 0),
).flatMap((scopes) => [
  { scopes, everyAgent: true },
  { scopes, everyAgent: false },
]);

describe("the one scope table", () => {
  // TEST_SCENARIO: every procedure that asks for anything today has a planned scope, and it is one of the table's; a procedure that asks for nothing is named in every-way-in.test.ts instead.
  it("plans a scope of the table for every procedure that asks for one", () => {
    expect(Object.keys(PLANNED).sort()).toEqual(asked);
    for (const path of asked)
      expect(SCOPES, path).toHaveProperty([PLANNED[path]!.scope]);
  });

  // TEST_SCENARIO: every scope of the table is asked for somewhere: by a procedure, or by the sockets that open a session or a terminal on an Agent. A scope nothing asks for is a scope nobody needs.
  it("has no scope that nothing asks for", () => {
    const used = new Set<string>([
      ...Object.values(PLANNED).map((p) => p.scope),
      "sessions:manage",
      "terminal:manage",
    ]);
    expect(Object.keys(SCOPES).filter((s) => !used.has(s))).toEqual([]);
  });

  // TEST_SCENARIO: a scope the table keeps for the signed-in owner is planned for exactly the procedures that refuse every key today, and one it keeps for an operator for exactly the operator's procedures.
  it("keeps to a person and to an operator what only they may do today", () => {
    for (const path of asked) {
      const { gate } = gateOf(path);
      const { heldBy } = SCOPES[PLANNED[path]!.scope];
      expect(heldBy === "person", path).toBe(gate === PERSON_ONLY);
      expect(heldBy === "operator", path).toBe(gate === OPERATOR_ONLY);
    }
  });

  // TEST_SCENARIO: every key that can exist today, with every set of today's scopes, bound to every Agent or to some, has its scopes rewritten by the one rule. With the rewritten scopes it is let through by exactly the procedures it is let through today, and the rule is the committed one, so a change of the plan that moves anyone's access shows as a changed line.
  it("lets every rewritten key through exactly where it goes today", () => {
    const rule = migration();
    if (process.env.RECORD_SCOPE_MIGRATION === "1")
      writeFileSync(MIGRATION_FILE, JSON.stringify(rule, null, 2) + "\n");
    expect(rule).toEqual(read("./scope-migration.json"));
    const moved: string[] = [];
    for (const key of KEYS) {
      const held = [...new Set(key.scopes.flatMap((s) => rule[s]))];
      for (const path of forKeys) {
        const { enough, everyAgent } = gateOf(path);
        const today =
          key.scopes.some((s) => enough!.includes(s)) &&
          (!everyAgent || key.everyAgent);
        const planned =
          holds(held, PLANNED[path]!.scope) && (!everyAgent || key.everyAgent);
        if (today !== planned)
          moved.push(`${path} for [${key.scopes.join(" ")}]`);
      }
    }
    expect(moved).toEqual([]);
  });
});
