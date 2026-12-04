import { type Scope, SCOPES } from "api-server-api";

export interface ScopeRow {
  thing: string;
  title: string;
  about: string;
  scopes: readonly Scope[];
}

const VERB_ORDER = ["read", "create", "manage", "delete", "serve"];

const titleOf = (thing: string): string => {
  const words = thing.replace(/([A-Z])/g, " $1").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/* UNIT_BOUNDARY_DESCRIPTION: the scopes a key may hold, one row per thing they name, in the table's order: `sessions:read` and `sessions:manage` are one row with a box for each verb. The row says what the widest of its scopes is about, which includes what the narrower ones are about. */
export function scopeRows(scopes: readonly Scope[]): ScopeRow[] {
  const rows = new Map<string, Scope[]>();
  for (const scope of scopes) {
    const [thing] = scope.split(":") as [string];
    rows.set(thing, [...(rows.get(thing) ?? []), scope]);
  }
  return [...rows].map(([thing, list]) => {
    const sorted = [...list].sort(
      (a, b) => VERB_ORDER.indexOf(verbOf(a)) - VERB_ORDER.indexOf(verbOf(b)),
    );
    const widest = sorted.find((s) => verbOf(s) === "manage") ?? sorted[0]!;
    return {
      thing,
      title: titleOf(thing),
      about: SCOPES[widest].about,
      scopes: sorted,
    };
  });
}

export const verbOf = (scope: Scope): string => scope.split(":")[1]!;

export const verbLabel = (scope: Scope): string => {
  const verb = verbOf(scope);
  return verb.charAt(0).toUpperCase() + verb.slice(1);
};

/* UNIT_BOUNDARY_DESCRIPTION: a scope the key holds because it holds a wider one: managing a thing includes reading it, so a key that manages it shows the read as held, and needs no second scope for it. */
export function impliedBy(held: ReadonlySet<Scope>, scope: Scope): boolean {
  if (verbOf(scope) !== "read") return false;
  const [thing] = scope.split(":") as [string];
  return held.has(`${thing}:manage` as Scope);
}

/* UNIT_BOUNDARY_DESCRIPTION: what one column of a key holds: the ticked scopes that column offers, so a box ticked before the key's kind changed neither shows nor counts in it. */
export function tickedIn(
  selected: ReadonlySet<Scope>,
  offered: readonly Scope[],
): ReadonlySet<Scope> {
  return new Set(offered.filter((scope) => selected.has(scope)));
}

/* UNIT_BOUNDARY_DESCRIPTION: what a key is sent holding for one column: what is ticked there, without a read that a manage ticked in the same column already includes. */
export function sentFrom(ticked: ReadonlySet<Scope>): Scope[] {
  return [...ticked].filter((scope) => !impliedBy(ticked, scope));
}
