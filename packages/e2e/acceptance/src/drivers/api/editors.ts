import type { AgentAccess } from "api-server-api";
import { attempt } from "../../keys.js";
import { emailOf } from "../../people.js";
import type { World } from "../../world.js";
import type { EditorsDriver } from "../driver.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: an owner names and removes an agent's editors over the public API, by the verified email each editor signs in with. Naming one puts the agent's editors back as they were when the example ends, so a warm agent is never left shared with a persona of a later example.
 */
/* UNIT_BOUNDARY_DESCRIPTION: the Editor List as the owner reads it; any other role on the agent fails the example, since only the owner changes the list. */
function editorsSeenByOwner(access: AgentAccess): string[] {
  if (access.role !== "owner")
    throw new Error(`expected the owner's view, got the ${access.role} role`);
  return access.editors;
}

export function apiEditors(world: World): EditorsDriver {
  return {
    async name(owner, editor, agentName) {
      const id = world.agent(agentName).id;
      const before = editorsSeenByOwner(
        (await owner.api.agents.get.query({ id })).access,
      );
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
      const editors = editorsSeenByOwner(
        (await owner.api.agents.get.query({ id })).access,
      );
      await owner.api.agents.setEditors.mutate({
        id,
        editors: editors.filter((e) => e !== email),
      });
      world.note({ step: "editor removed", agent: agentName, email });
    },
    async tryToName(owner, editor, agentName) {
      const id = world.agent(agentName).id;
      const before = editorsSeenByOwner(
        (await owner.api.agents.get.query({ id })).access,
      );
      const email = await emailOf(editor);
      world.outcome = await attempt(() =>
        owner.api.agents.setEditors.mutate({
          id,
          editors: [...before, email],
        }),
      );
      if (world.outcome.refused === undefined)
        world.undo.push(() =>
          owner.api.agents.setEditors.mutate({ id, editors: before }),
        );
      world.note({ step: "editor tried", agent: agentName, email });
    },
  };
}
