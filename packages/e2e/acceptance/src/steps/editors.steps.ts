import { createBdd } from "playwright-bdd";

import { test } from "../fixtures.js";
import type { Persona } from "../people.js";

const { Given, When } = createBdd(test);

Given(
  "{word} has named {word} an editor of {string}",
  async ({ given, person }, owner: Persona, editor: Persona, agent: string) =>
    given.editors.name(await person(owner), await person(editor), agent),
);

When(
  "{word} takes {word} off the editors of {string}",
  async ({ driver, person }, owner: Persona, editor: Persona, agent: string) =>
    driver.editors.remove(await person(owner), await person(editor), agent),
);
