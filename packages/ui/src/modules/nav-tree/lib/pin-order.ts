import type { OrderDrop } from "../../agents/lib/sidebar-order.js";

export function pinsAfterMove(
  sessionIds: readonly string[],
  sessionId: string,
  drop: OrderDrop,
): string[] | null {
  if (drop.id === sessionId) return null;
  if (!sessionIds.includes(sessionId) || !sessionIds.includes(drop.id))
    return null;
  const rest = sessionIds.filter((id) => id !== sessionId);
  const at = rest.indexOf(drop.id) + (drop.after ? 1 : 0);
  const next = [...rest.slice(0, at), sessionId, ...rest.slice(at)];
  return next.every((id, i) => id === sessionIds[i]) ? null : next;
}

export function pinsAfterStep(
  sessionIds: readonly string[],
  sessionId: string,
  step: -1 | 1,
): string[] | null {
  const at = sessionIds.indexOf(sessionId);
  const neighbour = sessionIds[at + step];
  if (at === -1 || neighbour === undefined) return null;
  return pinsAfterMove(sessionIds, sessionId, {
    id: neighbour,
    after: step > 0,
  });
}
