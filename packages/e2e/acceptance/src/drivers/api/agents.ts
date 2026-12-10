import { expect, test } from "@playwright/test";

import { mockTemplateId } from "../../config.js";
import { attempt } from "../../keys.js";
import { emailOf, type Person } from "../../people.js";
import type { World } from "../../world.js";
import type { AgentsDriver } from "../driver.js";

interface Listed {
  name: string;
  ownerEmail: string | null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: a person's agents over the public API: every agent the web app lists for them, the ones they own and the ones shared with them, each with the owner it names when it is shared. A change or a restart that is refused is kept as the example's outcome.
 */
export function apiAgents(world: World): AgentsDriver {
  const listings = new Map<string, Listed[]>();
  const listed = async (person: Person): Promise<Listed[]> =>
    (await person.api.agents.list.query({ scope: "all" })).map((a) => ({
      name: a.name,
      ownerEmail: a.access.role === "editor" ? a.access.ownerEmail : null,
    }));
  return {
    async lookAt(person) {
      const agents = await listed(person);
      world.note({ step: "agents listed", persona: person.persona, agents });
      listings.set(person.persona, agents);
    },
    async expectListed(person, name, shown) {
      const names = (
        listings.get(person.persona) ?? (await listed(person))
      ).map((a) => a.name);
      expect(names.includes(world.nameOf(name))).toBe(shown);
    },
    async expectOwnedBy(person, name, owner) {
      const agent = (
        listings.get(person.persona) ?? (await listed(person))
      ).find((a) => a.name === world.nameOf(name));
      expect(agent, `${person.persona} does not see ${name}`).toBeDefined();
      expect(agent!.ownerEmail).toBe(await emailOf(owner));
    },
    async describe(person, name, description) {
      world.outcome = await attempt(() =>
        person.api.agents.update.mutate({
          id: world.agent(name).id,
          description: world.unique(description),
        }),
      );
    },
    async restart(person, name) {
      world.outcome = await attempt(() =>
        person.api.agents.restart.mutate({ id: world.agent(name).id }),
      );
    },
    async makeGeneralAgent() {
      test.skip(true, "a general agent is made from the web UI's sidebar");
    },
    async make(person, name) {
      const made = await person.api.agents.create.mutate({
        name: world.unique(name),
        templateId: mockTemplateId,
      });
      world.agents.set(name, {
        owner: person.persona,
        name: made.name,
        id: made.id,
      });
      world.made.push({ kind: "agent", owner: person.persona, id: made.id });
      world.note({ step: "agent made", name: made.name, id: made.id });
    },
    async makeSubAgent(person, name, parent) {
      const made = await person.api.agents.createSubAgent.mutate({
        parentId: world.agent(parent).id,
        name: world.unique(name),
      });
      world.agents.set(name, {
        owner: world.agent(parent).owner,
        name: made.name,
        id: made.id,
      });
      world.made.push({
        kind: "agent",
        owner: world.agent(parent).owner,
        id: made.id,
      });
      world.note({ step: "sub-agent made", name: made.name, id: made.id });
    },
    async makeRestricted(person, alias) {
      const made = await person.api.agents.create.mutate({
        name: world.unique(alias),
        templateId: mockTemplateId,
        restricted: true,
      });
      world.agents.set(alias, {
        owner: person.persona,
        name: made.name,
        id: made.id,
      });
      world.made.push({ kind: "agent", owner: person.persona, id: made.id });
      world.note({ step: "restricted agent made", id: made.id });
    },
    async expectRestricted(person, name) {
      const agent = await person.api.agents.get.query({
        id: world.agent(name).id,
      });
      expect(agent.restricted).toBe(true);
    },
    async expectNoRestrictedOffer(person) {
      const outcome = await attempt(async () => {
        const made = await person.api.agents.create.mutate({
          name: world.unique("offer"),
          templateId: mockTemplateId,
          restricted: true,
        });
        world.made.push({ kind: "agent", owner: person.persona, id: made.id });
      });
      world.note({ step: "restricted agent asked for", outcome });
      expect("refused" in outcome ? outcome.refused : "made").toBe("FORBIDDEN");
    },
    async expectProvider(person, agentName, templateId) {
      const { connections } =
        await person.api.connections.getAgentConnections.query({
          agentId: world.agent(agentName).id,
        });
      const owned = new Map(
        (await person.api.connections.list.query()).map((c) => [
          c.id,
          c.templateId,
        ]),
      );
      const granted = connections.map((c) => owned.get(c.connectionId));
      world.note({ step: "agent's grants", agentName, granted });
      expect(granted).toContain(templateId);
    },
    async expectIdle() {
      test.skip(true, "Idle is how the web UI reads a sleeping agent");
    },
    async openSettingsFromAnswer() {
      test.skip(true, "an agent's settings modal is the web UI's");
    },
    async openOldAddress() {
      test.skip(true, "an agent's settings modal is the web UI's");
    },
    async expectSettingsOverChat() {
      test.skip(true, "an agent's settings modal is the web UI's");
    },
    async remove(person, name) {
      const agent = world.agent(name);
      await person.api.agents.delete.mutate({ id: agent.id });
      await expect
        .poll(
          async () =>
            (await person.api.agents.list.query()).some(
              (a) => a.id === agent.id,
            ),
          { timeout: 120_000, intervals: [2_000] },
        )
        .toBe(false);
      listings.delete(person.persona);
    },
  };
}
