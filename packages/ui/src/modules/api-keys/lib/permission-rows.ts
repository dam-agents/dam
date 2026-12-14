import { type Permission, PERMISSIONS } from "api-server-api";

export interface PermissionRow {
  thing: string;
  title: string;
  about: string;
  permissions: readonly Permission[];
}

const VERB_ORDER = ["read", "manage"];

const titleOf = (thing: string): string => {
  const words = thing.replace(/([A-Z])/g, " $1").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export const verbOf = (permission: Permission): string =>
  permission.split(":")[1]!;

export const verbLabel = (permission: Permission): string => {
  const verb = verbOf(permission);
  return verb.charAt(0).toUpperCase() + verb.slice(1);
};

/* UNIT_BOUNDARY_DESCRIPTION: the permissions a key may hold, one row per thing they name, in the table's order: `sessions:read` and `sessions:manage` are one row with a box for each verb. The row says what the widest of its permissions is about, which includes what the narrower one is about. */
export function permissionRows(
  permissions: readonly Permission[],
): PermissionRow[] {
  const rows = new Map<string, Permission[]>();
  for (const permission of permissions) {
    const [thing] = permission.split(":") as [string];
    rows.set(thing, [...(rows.get(thing) ?? []), permission]);
  }
  return [...rows].map(([thing, list]) => {
    const sorted = [...list].sort(
      (a, b) => VERB_ORDER.indexOf(verbOf(a)) - VERB_ORDER.indexOf(verbOf(b)),
    );
    const widest = sorted.find((p) => verbOf(p) === "manage") ?? sorted[0]!;
    return {
      thing,
      title: titleOf(thing),
      about: PERMISSIONS[widest].about,
      permissions: sorted,
    };
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: a read the key holds because it manages the same thing: managing a thing includes reading it, so the read shows as held and is not sent on its own. */
export function impliedBy(
  held: ReadonlySet<Permission>,
  permission: Permission,
): boolean {
  if (verbOf(permission) !== "read") return false;
  const [thing] = permission.split(":") as [string];
  return held.has(`${thing}:manage` as Permission);
}

/* UNIT_BOUNDARY_DESCRIPTION: what one column of a key holds: the ticked permissions that column offers, so a box ticked before the key's kind changed neither shows nor counts in it. */
export function tickedIn(
  selected: ReadonlySet<Permission>,
  offered: readonly Permission[],
): ReadonlySet<Permission> {
  return new Set(offered.filter((permission) => selected.has(permission)));
}

/* UNIT_BOUNDARY_DESCRIPTION: what a key is sent holding for one column: what is ticked there, without a read that a manage ticked in the same column already includes. */
export function sentFrom(ticked: ReadonlySet<Permission>): Permission[] {
  return [...ticked].filter((permission) => !impliedBy(ticked, permission));
}
