import { expect } from "@playwright/test";
import { createBdd } from "playwright-bdd";

import { test } from "../fixtures.js";
import { attempt } from "../keys.js";
import type { Persona } from "../people.js";

const { Given, When, Then } = createBdd(test);

Given(
  "{word} has a knowledge base called {string} that shares its folder {string}",
  async ({ setup }, persona: Persona, name: string, folder: string) =>
    setup.knowledgeBase(persona, name, folder),
);

When(
  "{word} tries to share {string}",
  async ({ person, world }, persona: Persona, kb: string) => {
    const owner = await person(persona);
    world.outcome = await attempt(() =>
      owner.api.kbShares.create.mutate({
        agentId: world.agent(kb).id,
        roots: ["wiki"],
      }),
    );
  },
);

Then(
  "{word} is refused because sharing is paused",
  async ({ world }, _persona: Persona) => {
    expect(world.outcome?.refused, "the share was created").toBe(
      "PRECONDITION_FAILED",
    );
    expect(world.outcome?.message).toContain("paused");
  },
);
