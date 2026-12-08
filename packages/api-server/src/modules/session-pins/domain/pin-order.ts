export interface OrderedPin {
  sessionId: string;
  position: number | null;
  pinnedAt: Date;
}

const byPinOrder = (a: OrderedPin, b: OrderedPin): number => {
  if (a.position !== b.position) {
    if (a.position === null) return -1;
    if (b.position === null) return 1;
    return a.position - b.position;
  }
  const byTime = a.pinnedAt.getTime() - b.pinnedAt.getTime();
  if (byTime !== 0) return byTime;
  return a.sessionId.localeCompare(b.sessionId);
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: the order of one user's pinned Sessions inside
 * one Agent. Pins sort by stored position, pins with no position first, then
 * by pinned time, oldest first. Pins made before positions existed have none,
 * so they keep the order they were pinned in. A new pin takes the next
 * position after the highest one, so it sorts after every other pin. A new
 * order puts the named Sessions first and every other pin after them in its
 * old order, so the positions it stores run from 0 with no gap.
 */
export const pinOrder = {
  rank<T extends OrderedPin>(pins: readonly T[]): T[] {
    return [...pins].sort(byPinOrder);
  },

  nextPosition(pins: readonly OrderedPin[]): number {
    const positions = pins.flatMap((pin) =>
      pin.position === null ? [] : [pin.position],
    );
    return positions.length === 0 ? 0 : Math.max(...positions) + 1;
  },

  reorder(
    pins: readonly OrderedPin[],
    sessionIds: readonly string[],
  ): string[] {
    const pinned = new Set(pins.map((pin) => pin.sessionId));
    const named = [...new Set(sessionIds)].filter((id) => pinned.has(id));
    const first = new Set(named);
    const rest = pinOrder
      .rank(pins)
      .map((pin) => pin.sessionId)
      .filter((id) => !first.has(id));
    return [...named, ...rest];
  },
};
