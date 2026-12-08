import { createBdd } from "playwright-bdd";

import { test } from "../fixtures.js";
import type { Persona } from "../people.js";

const { When, Then } = createBdd(test);

When(
  "{word} makes a schedule called {string} on {string}",
  async ({ driver, person }, persona: Persona, name: string, agent: string) =>
    driver.schedules.make(await person(persona), agent, name),
);

Then(
  "{string} has a schedule called {string}",
  async ({ driver, person, world }, agent: string, name: string) =>
    driver.schedules.expectListed(
      await person(world.agent(agent).owner),
      agent,
      name,
      true,
    ),
);

Then(
  "{string} has no schedule called {string}",
  async ({ driver, person, world }, agent: string, name: string) =>
    driver.schedules.expectListed(
      await person(world.agent(agent).owner),
      agent,
      name,
      false,
    ),
);
