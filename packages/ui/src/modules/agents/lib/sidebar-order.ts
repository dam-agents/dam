import { SIDEBAR_ORDER_MAX } from "api-server-api";

export interface OrderDrop {
  id: string;
  after: boolean;
}

function createdAt(value: string | null | undefined): number {
  const at = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
}

export function manualOrder<T>(
  items: readonly T[],
  order: readonly string[],
  idOf: (item: T) => string,
  createdAtOf: (item: T) => string | null | undefined,
): T[] {
  const rank = new Map(order.map((id, at) => [id, at]));
  const ranked = items.filter((item) => rank.has(idOf(item)));
  const rest = items.filter((item) => !rank.has(idOf(item)));
  ranked.sort((a, b) => rank.get(idOf(a))! - rank.get(idOf(b))!);
  // UNIT_BOUNDARY_DESCRIPTION: an Agent the stored order does not name yet is one the user has just made, and it joins the list at its foot rather than pushing everything else down.
  rest.sort((a, b) => {
    const [atA, atB] = [createdAt(createdAtOf(a)), createdAt(createdAtOf(b))];
    if (atA !== atB) {
      if (!Number.isFinite(atA)) return 1;
      if (!Number.isFinite(atB)) return -1;
      return atA < atB ? -1 : 1;
    }
    const [idA, idB] = [idOf(a), idOf(b)];
    return idA < idB ? -1 : idA > idB ? 1 : 0;
  });
  return [...ranked, ...rest];
}

function capped(order: string[], shown: ReadonlySet<string>): string[] {
  let over = order.length - SIDEBAR_ORDER_MAX;
  if (over <= 0) return order;
  const kept = [...order];
  for (let at = kept.length - 1; at >= 0 && over > 0; at--) {
    if (shown.has(kept[at]!)) continue;
    kept.splice(at, 1);
    over--;
  }
  return kept.slice(0, SIDEBAR_ORDER_MAX);
}

/** UNIT_BOUNDARY_DESCRIPTION: the drag scope of one level of a list of Agents: `list` names the list, own or shared; `level` the parent whose sub-agents the level holds, or null for the top level. A row takes a drop only from its own level, so no drag moves an Agent between levels. */
export function levelScope(
  list: "own" | "shared",
  level: string | null,
): string {
  return level === null ? list : `${list}:${level}`;
}

export function orderAfterMove(
  order: readonly string[],
  shown: readonly string[],
  id: string,
  drop: OrderDrop,
): string[] | null {
  if (drop.id === id) return null;
  const stored = new Set(order);
  const all = [...shown.filter((item) => !stored.has(item)), ...order];
  if (!shown.includes(id) || !shown.includes(drop.id)) return null;
  const rest = all.filter((item) => item !== id);
  const at = rest.indexOf(drop.id) + (drop.after ? 1 : 0);
  return capped([...rest.slice(0, at), id, ...rest.slice(at)], new Set(shown));
}

export function orderAfterStep(
  order: readonly string[],
  shown: readonly string[],
  id: string,
  step: -1 | 1,
): string[] | null {
  const at = shown.indexOf(id);
  const neighbour = shown[at + step];
  if (at === -1 || neighbour === undefined) return null;
  return orderAfterMove(order, shown, id, { id: neighbour, after: step > 0 });
}
