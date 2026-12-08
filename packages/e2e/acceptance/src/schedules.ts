import type { ApiClient } from "e2e-shared";

import type { World } from "./world.js";

/** UNIT_BOUNDARY_DESCRIPTION: the schedule an Example names, the same whoever makes it: a person or a key through the API, or an agent with the platform's CLI. It runs daily at 03:00 UTC, so it never fires while an Example runs, and its name and task are unique to the run. One made through the API is deleted when the Example ends. */
export const nightly = {
  async make(world: World, api: ApiClient, agentId: string, name: string) {
    const made = await api.schedules.createRRule.mutate({
      name: world.unique(name),
      agentId,
      rrule: "FREQ=DAILY;BYHOUR=3;BYMINUTE=0;BYSECOND=0",
      timezone: "UTC",
      task: world.unique(name),
    });
    world.undo.push(() => api.schedules.delete.mutate({ id: made.id }));
    world.note({ step: "schedule made", name: made.name, id: made.id });
    return made;
  },
  command(world: World, agentId: string, name: string): string {
    return `schedule create ${agentId} --name ${world.unique(name)} --task ${world.unique(name)} --daily 03:00 --timezone UTC`;
  },
};
