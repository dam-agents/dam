import { expect } from "@playwright/test";
import { createBdd } from "playwright-bdd";

import { mockTemplateId } from "../config.js";
import { test } from "../fixtures.js";
import type { Persona } from "../people.js";
import { nightly } from "../schedules.js";
import { exited, idOf, onThePlatform, unreachable } from "../scripted.js";

const { Given, When, Then } = createBdd(test);

Given(
  "{word} has a running agent called {string} that answers with the agents it sees on the platform",
  async ({ setup }, persona: Persona, name: string) =>
    setup.runningAgent(persona, name, {
      shell: onThePlatform("agent list --json"),
    }),
);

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
  "{string} makes a schedule called {string} for {string} on the platform when it answers",
  async ({ setup, world }, agent: string, schedule: string, other: string) =>
    setup.script(agent, (self) =>
      onThePlatform(
        nightly.command(world, idOf(world, other, agent, self), schedule),
      ),
    ),
);

Given(
  "{word} has a running agent called {string} that makes an App called {string} on the platform when it answers",
  async ({ setup, world }, persona: Persona, name: string, app: string) =>
    setup.runningAgent(persona, name, {
      shell: onThePlatform(
        `app create ${world.unique(app)} --endpoint web:8080`,
      ),
    }),
);

Given(
  "{word} has switched off managing schedules for {string} on itself",
  async ({ given, person }, persona: Persona, agent: string) =>
    given.connections.switchOffOnKey(
      await person(persona),
      agent,
      "itself",
      "schedules:manage",
    ),
);

Given(
  "{word} has switched off managing schedules for {string} on its sub-agents",
  async ({ given, person }, persona: Persona, agent: string) =>
    given.connections.switchOffOnKey(
      await person(persona),
      agent,
      "subAgents",
      "schedules:manage",
    ),
);

Given(
  "{word} has taken the platform's connection from {string}",
  async ({ given, person }, persona: Persona, agent: string) =>
    given.connections.takePlatform(await person(persona), agent),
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

/* UNIT_BOUNDARY_DESCRIPTION: the agent's command reached the platform and the platform refused it, whichever way: as forbidden, or as not found where the agent holds no role at all. Each Example's next step checks that nothing changed. */
Then(
  "the platform refuses {string}",
  async ({ driver, person, world }, agent: string) => {
    const owner = await person(world.agent(agent).owner);
    await driver.chat.expectAnswer(owner, agent, exited);
    await driver.chat.expectAnswerWithout(owner, agent, `${exited} 0`);
    await driver.chat.expectAnswerWithout(owner, agent, unreachable);
  },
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
