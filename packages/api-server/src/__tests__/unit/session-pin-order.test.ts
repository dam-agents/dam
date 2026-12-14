// TEST_OVERVIEW: the order of one user's pinned Sessions inside one Agent. Pins sort by stored position, pins with no position first, then by pinned time, oldest first. A new pin takes the next position, so it lands at the bottom. A new order puts the named Sessions first and every other pin after them in its old order.
import { describe, expect, it } from "vitest";

import {
  type OrderedPin,
  pinOrder,
} from "../../modules/session-pins/domain/pin-order.js";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));

const pin = (
  sessionId: string,
  minute: number,
  position: number | null = null,
): OrderedPin => ({ sessionId, pinnedAt: at(minute), position });

const ids = (pins: readonly OrderedPin[]) => pins.map((p) => p.sessionId);

function pinNew(pins: OrderedPin[], sessionId: string, minute: number) {
  return [...pins, pin(sessionId, minute, pinOrder.nextPosition(pins))];
}

function applyOrder(pins: readonly OrderedPin[], sessionIds: string[]) {
  const order = pinOrder.reorder(pins, sessionIds);
  return pins.map((p) => ({ ...p, position: order.indexOf(p.sessionId) }));
}

describe("session pin order", () => {
  // TEST_SCENARIO: pins made before positions existed all have a null position. They keep the order they were pinned in, oldest first.
  it("ranks pins with no position by pinned time, oldest first", () => {
    const pins = [pin("c", 3), pin("a", 1), pin("b", 2)];
    expect(ids(pinOrder.rank(pins))).toEqual(["a", "b", "c"]);
  });

  // TEST_SCENARIO: the first pin made after this change gets position 0. It must still sort after the older pins that have no position.
  it("puts a new pin after pins with no position", () => {
    const pins = pinNew([pin("a", 1), pin("b", 2)], "c", 3);
    expect(pins.at(-1)?.position).toBe(0);
    expect(ids(pinOrder.rank(pins))).toEqual(["a", "b", "c"]);
  });

  // TEST_SCENARIO: after the user sets an order, every pin has a position. A new pin takes the next one and lands at the bottom, not at the place its pinned time would give.
  it("puts a new pin at the bottom after a reorder", () => {
    const reordered = applyOrder(
      [pin("a", 1), pin("b", 2), pin("c", 3)],
      ["c", "b", "a"],
    );
    const pins = pinNew(reordered, "d", 4);
    expect(pins.at(-1)?.position).toBe(3);
    expect(ids(pinOrder.rank(pins))).toEqual(["c", "b", "a", "d"]);
  });

  // TEST_SCENARIO: the UI may send an order that misses a pin or names a Session that is not pinned. The pins it misses keep their old order after the named ones, and an unknown id gets no position.
  it("orders the named pins first, the rest after, and drops unknown ids", () => {
    const pins = [pin("a", 1), pin("b", 2), pin("c", 3), pin("d", 4)];
    expect(pinOrder.reorder(pins, ["c", "x", "a"])).toEqual([
      "c",
      "a",
      "b",
      "d",
    ]);
  });
});
