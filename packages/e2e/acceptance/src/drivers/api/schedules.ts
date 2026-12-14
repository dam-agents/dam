import { expect } from "@playwright/test";

import { nightly } from "../../schedules.js";
import type { World } from "../../world.js";
import type { SchedulesDriver } from "../driver.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: an agent's schedules over the public API: a person makes one, and the agent's owner reads which the agent has. Every schedule the owner finds with the example's name is deleted when the example ends, whoever made it, an agent with the platform's CLI included.
 */
export function apiSchedules(world: World): SchedulesDriver {
  return {
    async make(person, agentName, name) {
      await nightly.make(world, person.api, world.agent(agentName).id, name);
    },
    async expectListed(owner, agentName, name, listed) {
      const found = (
        await owner.api.schedules.list.query({
          agentId: world.agent(agentName).id,
        })
      ).filter((s) => s.name === world.unique(name));
      for (const s of found)
        world.undo.push(() => owner.api.schedules.delete.mutate({ id: s.id }));
      world.note({ step: "schedules listed", agent: agentName, found });
      expect(
        found.length > 0,
        `${agentName} ${listed ? "has no" : "has a"} schedule called ${name}`,
      ).toBe(listed);
    },
  };
}
