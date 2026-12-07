import { emailOf } from "../../people.js";
import type { World } from "../../world.js";
import type { EditorsDriver } from "../driver.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: an owner names and removes an agent's editors over the public API, by the verified email each editor signs in with. Naming one puts the agent's editors back as they were when the example ends, so a warm agent is never left shared with a persona of a later example.
 */
export function apiEditors(world: World): EditorsDriver {
  return {
    async name(owner, editor, agentName) {
      const id = world.agent(agentName).id;
      const before = (await owner.api.agents.get.query({ id })).access.editors;
      const email = await emailOf(editor);
      await owner.api.agents.setEditors.mutate({
        id,
        editors: [...before, email],
      });
      world.undo.push(() =>
        owner.api.agents.setEditors.mutate({ id, editors: before }),
      );
      world.note({ step: "editor named", agent: agentName, email });
    },
    async remove(owner, editor, agentName) {
      const id = world.agent(agentName).id;
      const email = await emailOf(editor);
      const { editors } = (await owner.api.agents.get.query({ id })).access;
      await owner.api.agents.setEditors.mutate({
        id,
        editors: editors.filter((e) => e !== email),
      });
      world.note({ step: "editor removed", agent: agentName, email });
    },
  };
}
