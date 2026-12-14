import { TRPCError } from "@trpc/server";
import {
  type AttentionItem,
  SESSION_PINS_MAX,
  type SessionPin,
  type SessionPinKey,
  type SessionPinsService,
} from "api-server-api";

import { pinOrder } from "../domain/pin-order.js";
import type {
  SessionPinsRepository,
  StoredSessionPin,
} from "../infrastructure/session-pins-repository.js";

const keyOf = (key: SessionPinKey) => `${key.agentId}:${key.sessionId}`;

const activityOf = (pin: SessionPin) =>
  pin.item ? (pin.item.activityAt ?? pin.item.createdAt) : null;

const ofAgent = (pins: readonly StoredSessionPin[], agentId: string) =>
  pins.filter((pin) => pin.agentId === agentId);

function ranksOf(pins: readonly StoredSessionPin[]): Map<string, number> {
  const ranks = new Map<string, number>();
  for (const agentId of new Set(pins.map((pin) => pin.agentId)))
    pinOrder
      .rank(ofAgent(pins, agentId))
      .forEach((pin, rank) => ranks.set(keyOf(pin), rank));
  return ranks;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: one user's pinned Sessions. A pin is only the
 * pair of Agent and Session and never asks the Agent whether the Session
 * exists. The list joins each pin with the user's attention record row, so
 * the sidebar shows a pinned row as it shows any other without waking the
 * Agent, newest activity first and pins with no row last. Each pin also
 * carries its position inside its Agent, the order the user set, which the
 * list order does not follow. Pinning and setting the order need the user to
 * own the Agent or to hold its `sessions` permission as an Agent Editor, and
 * a user holds at most SESSION_PINS_MAX pins; unpinning needs nothing, since
 * it only removes the user's own row.
 */
export function createSessionPinsService(deps: {
  repo: SessionPinsRepository;
  owner: string;
  mayPin: (agentId: string) => Promise<boolean>;
  attentionItemsOf: (
    owner: string,
    keys: readonly SessionPinKey[],
  ) => Promise<AttentionItem[]>;
}): SessionPinsService {
  const assertMayPin = async (agentId: string) => {
    if (!(await deps.mayPin(agentId)))
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "you cannot use sessions on this agent",
      });
  };

  return {
    async list() {
      const stored = await deps.repo.listForOwner(deps.owner);
      const ranks = ranksOf(stored);
      const items = new Map(
        (await deps.attentionItemsOf(deps.owner, stored)).map((item) => [
          keyOf(item),
          item,
        ]),
      );
      const pins = stored.map((pin): SessionPin => ({
        agentId: pin.agentId,
        sessionId: pin.sessionId,
        pinnedAt: pin.pinnedAt.toISOString(),
        position: ranks.get(keyOf(pin)) ?? 0,
        item: items.get(keyOf(pin)) ?? null,
      }));
      pins.sort((a, b) => {
        const at = activityOf(a);
        const bt = activityOf(b);
        if (at === bt) return b.pinnedAt.localeCompare(a.pinnedAt);
        if (at === null) return 1;
        if (bt === null) return -1;
        return bt.localeCompare(at);
      });
      return { pins };
    },

    async pin(key) {
      await assertMayPin(key.agentId);
      const agentPins = ofAgent(
        await deps.repo.listForOwner(deps.owner),
        key.agentId,
      );
      if (agentPins.some((pin) => pin.sessionId === key.sessionId)) return;
      if ((await deps.repo.countForOwner(deps.owner)) >= SESSION_PINS_MAX)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `you can pin at most ${SESSION_PINS_MAX} sessions; unpin one first`,
        });
      await deps.repo.insert(deps.owner, key, pinOrder.nextPosition(agentPins));
    },

    async unpin(key) {
      await deps.repo.delete(deps.owner, key);
    },

    async setOrder({ agentId, sessionIds }) {
      await assertMayPin(agentId);
      const agentPins = ofAgent(
        await deps.repo.listForOwner(deps.owner),
        agentId,
      );
      await deps.repo.setPositions(
        deps.owner,
        agentId,
        pinOrder.reorder(agentPins, sessionIds),
      );
    },
  };
}
