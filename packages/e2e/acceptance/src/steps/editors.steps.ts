import { expect } from "@playwright/test";
import { ACTS_AS_OWNER_NOT_SHARED, SHARED_NOT_AS_OWNER } from "api-server-api";
import { createBdd } from "playwright-bdd";

import { test } from "../fixtures.js";
import type { Persona } from "../people.js";

const { Given, When, Then } = createBdd(test);

Given(
  "{word} has named {word} an editor of {string}",
  async ({ given, person }, owner: Persona, editor: Persona, agent: string) =>
    given.editors.name(await person(owner), await person(editor), agent),
);

Given(
  "{word} has made {string} act as its owner on the platform",
  async ({ given, person, world }, owner: Persona, agent: string) => {
    await given.connections.tryToHoldPlatformAsOwner(
      await person(owner),
      agent,
    );
    expect(world.outcome?.refused, world.outcome?.message).toBeUndefined();
    world.outcome = undefined;
  },
);

When(
  "{word} takes {word} off the editors of {string}",
  async ({ driver, person }, owner: Persona, editor: Persona, agent: string) =>
    driver.editors.remove(await person(owner), await person(editor), agent),
);

When(
  "{word} names {word} an editor of {string}",
  async ({ driver, person }, owner: Persona, editor: Persona, agent: string) =>
    driver.editors.tryToName(await person(owner), await person(editor), agent),
);

When(
  "{word} makes {string} act as its owner on the platform",
  async ({ driver, person }, owner: Persona, agent: string) =>
    driver.connections.tryToHoldPlatformAsOwner(await person(owner), agent),
);

Then(
  "{word} is refused because {string} acts as its owner on the platform",
  async ({ world }, _persona: Persona, _agent: string) => {
    expect(world.outcome?.refused, "the editor was named").toBe(
      "PRECONDITION_FAILED",
    );
    expect(world.outcome?.message).toContain(ACTS_AS_OWNER_NOT_SHARED);
  },
);

Then(
  "{word} is refused because {string} has Agent Editors",
  async ({ world }, _persona: Persona, _agent: string) => {
    expect(world.outcome?.refused, "the agent acts as its owner").toBe(
      "PRECONDITION_FAILED",
    );
    expect(world.outcome?.message).toContain(SHARED_NOT_AS_OWNER);
  },
);
