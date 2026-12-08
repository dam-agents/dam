import { expect } from "@playwright/test";
import { createBdd } from "playwright-bdd";

import { mockTemplateId } from "../config.js";
import { test } from "../fixtures.js";
import type { Persona } from "../people.js";
import { nightly } from "../schedules.js";
import type { World } from "../world.js";

const { Given, When, Then } = createBdd(test);

const exited = "dam exited";

/** UNIT_BOUNDARY_DESCRIPTION: a command the mock runs in its machine on every turn with the platform's CLI, as a harness's shell tool does, so the call leaves through the agent's gateway with the agent's own key. Its answer ends with the status the CLI exited with: 0 when the platform did what was asked, 1 when it refused. */
const onThePlatform = (command: string) =>
  `dam ${command} 2>&1; echo "${exited} $?"`;

Given(
  "{word} has a running agent called {string} that answers with the agents it sees on the platform",
  async ({ setup }, persona: Persona, name: string) =>
    setup.runningAgent(persona, name, {
      shell: onThePlatform("agent list --json"),
    }),
);

/** UNIT_BOUNDARY_DESCRIPTION: the id of the agent a scripted command names: the scripted agent's own when it names itself, else that of an agent an earlier step made. */
const idOf = (world: World, named: string, scripted: string, self: string) =>
  named === scripted ? self : world.agent(named).id;

Given(
  "{word} has a running agent called {string} that deletes {string} on the platform when it answers",
  async ({ setup, world }, persona: Persona, name: string, other: string) =>
    setup.runningAgent(persona, name, {
      shell: (self) =>
        onThePlatform(`agent delete ${idOf(world, other, name, self)} --yes`),
    }),
);

Given(
  "{word} has a running agent called {string} that makes a schedule called {string} for itself on the platform when it answers",
  async ({ setup, world }, persona: Persona, name: string, schedule: string) =>
    setup.runningAgent(persona, name, {
      shell: (self) => onThePlatform(nightly.command(world, self, schedule)),
    }),
);

Given(
  "{word} has a running agent called {string} that makes a schedule called {string} for {string} on the platform when it answers",
  async (
    { setup, world },
    persona: Persona,
    name: string,
    schedule: string,
    other: string,
  ) =>
    setup.runningAgent(persona, name, {
      shell: (self) =>
        onThePlatform(
          nightly.command(world, idOf(world, other, name, self), schedule),
        ),
    }),
);

Given(
  "{word} has a running agent called {string} that makes an agent called {string} on the platform when it answers",
  async ({ setup, world }, persona: Persona, name: string, made: string) =>
    setup.runningAgent(persona, name, {
      shell: onThePlatform(
        `agent create ${world.unique(made)} --template ${mockTemplateId}`,
      ),
    }),
);

Given(
  "{word} has switched off managing schedules for {string} on itself",
  async ({ given, person }, persona: Persona, agent: string) =>
    given.connections.switchOffAsItself(
      await person(persona),
      agent,
      "schedules:manage",
    ),
);

When(
  "{word} looks at the connections of {string}",
  async ({ driver, person }, persona: Persona, agent: string) =>
    driver.connections.lookAtAgent(await person(persona), agent),
);

When(
  "{word} takes the platform's connection from {string}",
  async ({ driver, person }, persona: Persona, agent: string) =>
    driver.connections.takePlatform(await person(persona), agent),
);

Then(
  "{string} holds the platform's connection as itself",
  async ({ driver, person, world }, agent: string) =>
    driver.connections.expectPlatformHeld(
      await person(world.agent(agent).owner),
      agent,
      true,
    ),
);

Then(
  "{string} does not hold the platform's connection",
  async ({ driver, person, world }, agent: string) =>
    driver.connections.expectPlatformHeld(
      await person(world.agent(agent).owner),
      agent,
      false,
    ),
);

Then(
  "the platform refuses {string}",
  async ({ driver, person, world }, agent: string) =>
    driver.chat.expectAnswer(
      await person(world.agent(agent).owner),
      agent,
      `${exited} 1`,
    ),
);

Then(
  "{word} has no agent called {string}",
  async ({ person, world }, persona: Persona, name: string) => {
    const owner = await person(persona);
    const made = (await owner.api.agents.list.query()).find(
      (a) => a.name === world.unique(name),
    );
    if (made !== undefined)
      world.made.push({ kind: "agent", owner: persona, id: made.id });
    expect(made, `${name} was made`).toBeUndefined();
  },
);
