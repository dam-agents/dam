import { expect } from "@playwright/test";
import type { LiveEvent } from "api-server-api";
import { createWsApiClient } from "e2e-shared";

import type { World } from "../../world.js";
import type { LiveDriver } from "../driver.js";

const liveWithinMs = 10_000;

/**
 * UNIT_BOUNDARY_DESCRIPTION: an owner's live view over the public API: the one events subscription every browser tab holds, over the tRPC WebSocket. A change made elsewhere reaches it as a hint naming what changed, and the view re-reads that; the subscription opens with a sync hint, which says the view is up to date.
 */
export function apiLive(world: World): LiveDriver {
  const events = new Map<string, LiveEvent[]>();
  return {
    async watchAgents(person) {
      const received: LiveEvent[] = [];
      events.set(person.persona, received);
      const { api, close } = createWsApiClient(await person.token());
      const sub = api.events.owner.subscribe(undefined, {
        onData: (event) => received.push(event),
      });
      world.closers.push(() => {
        sub.unsubscribe();
        close();
      });
      await expect
        .poll(() => received.some((e) => e.topic === "sync"), {
          message: `${person.persona}'s live view never synced`,
        })
        .toBe(true);
    },
    async expectAgentChanged(person, agentName) {
      const received = events.get(person.persona);
      expect(received, `${person.persona} watches nothing`).toBeDefined();
      const { id } = world.agent(agentName);
      await expect
        .poll(
          () =>
            received!.some(
              (e) => e.topic === "agents" && "agentId" in e && e.agentId === id,
            ),
          {
            timeout: liveWithinMs,
            message: `${person.persona}'s live view heard nothing of ${agentName}`,
          },
        )
        .toBe(true);
    },
  };
}
