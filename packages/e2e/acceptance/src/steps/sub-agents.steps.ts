import { expect } from "@playwright/test";
import { createBdd } from "playwright-bdd";

import { test } from "../fixtures.js";
import type { Persona } from "../people.js";
import { idOf, onThePlatform } from "../scripted.js";

const { Given, When, Then } = createBdd(test);

/** UNIT_BOUNDARY_DESCRIPTION: the command that makes a sub-agent with the platform's CLI: the name, and the agent it goes under. */
const makes = (name: string, parentId: string) =>
  onThePlatform(`agent create ${name} --parent ${parentId}`);

Given(
  "{word} has a running agent called {string} that makes a sub-agent called {string} on the platform when it answers",
  async ({ setup, world }, persona: Persona, name: string, made: string) =>
    setup.runningAgent(persona, name, {
      shell: (self) => makes(world.unique(made), self),
    }),
);

Given(
  "{word} has a running agent called {string} that makes a sub-agent called {string} under {string} on the platform when it answers",
  async (
    { setup, world },
    persona: Persona,
    name: string,
    made: string,
    parent: string,
  ) =>
    setup.runningAgent(persona, name, {
      shell: makes(world.unique(made), world.agent(parent).id),
    }),
);

Given(
  "{word} has a running agent called {string} with a running sub-agent called {string}",
  async ({ setup }, persona: Persona, name: string, sub: string) => {
    await setup.runningAgent(persona, name);
    await setup.subAgent(name, sub, { running: true });
  },
);

Given(
  "{word} has a running agent called {string} with a sub-agent called {string}",
  async ({ setup }, persona: Persona, name: string, sub: string) => {
    await setup.runningAgent(persona, name);
    await setup.subAgent(name, sub);
  },
);

Given(
  "{word} has an agent called {string} with a sub-agent called {string}",
  async ({ setup }, persona: Persona, name: string, sub: string) => {
    await setup.agent(persona, name);
    await setup.subAgent(name, sub);
  },
);

Given(
  "{string} has a sub-agent called {string}",
  async ({ setup }, parent: string, sub: string) => setup.subAgent(parent, sub),
);

Given(
  "{string} makes a sub-agent called {string} on the platform when it answers",
  async ({ setup, world }, agent: string, made: string) =>
    setup.script(agent, (self) => makes(world.unique(made), self)),
);

Given(
  "{string} answers with the agents it sees on the platform",
  async ({ setup }, agent: string) =>
    setup.script(agent, onThePlatform("agent list --json")),
);

Given(
  "{string} deletes {string} on the platform when it answers",
  async ({ setup, world }, agent: string, other: string) =>
    setup.script(agent, (self) =>
      onThePlatform(`agent delete ${idOf(world, other, agent, self)} --yes`),
    ),
);

/* UNIT_BOUNDARY_DESCRIPTION: the new name is known to the example from here on, so a later step finds the agent by it only once the rename happened. */
Given(
  "{string} renames {string} to {string} on the platform when it answers",
  async ({ setup, world }, agent: string, other: string, renamed: string) => {
    const record = world.agent(other);
    const name = world.unique(renamed);
    await setup.script(agent, (self) =>
      onThePlatform(
        `agent update ${idOf(world, other, agent, self)} --name ${name}`,
      ),
    );
    world.agents.set(renamed, { ...record, name });
  },
);

When(
  "{word} makes a sub-agent called {string} under {string}",
  async ({ driver, person }, persona: Persona, name: string, parent: string) =>
    driver.agents.makeSubAgent(await person(persona), name, parent),
);

/* UNIT_BOUNDARY_DESCRIPTION: the owner of the parent reads the sub-agent in their own list of agents, marked with its parent. The step records it for the example, so later steps name it and the example deletes it when it ends. */
Then(
  "{string} is a sub-agent of {string}",
  async ({ person, world }, name: string, parent: string) => {
    const above = world.agent(parent);
    const owner = await person(above.owner);
    const listed = (await owner.api.agents.list.query()).find(
      (a) => a.name === world.nameOf(name) || a.name === world.unique(name),
    );
    if (listed !== undefined && !world.agents.has(name)) {
      world.agents.set(name, {
        owner: above.owner,
        name: listed.name,
        id: listed.id,
      });
      world.made.push({ kind: "agent", owner: above.owner, id: listed.id });
    }
    world.note({ step: "sub-agent read", name, parent: above.name, listed });
    expect(listed, `${name} was not made`).toBeDefined();
    expect(listed!.parentId).toBe(above.id);
  },
);
