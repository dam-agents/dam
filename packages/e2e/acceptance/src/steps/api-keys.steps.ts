import { expect } from "@playwright/test";
import { isScope, type Scope } from "api-server-api";
import { createBdd } from "playwright-bdd";

import { mockTemplateId } from "../config.js";
import { test } from "../fixtures.js";
import { attempt, makeKey } from "../keys.js";
import type { Persona } from "../people.js";
import type { World } from "../world.js";

const { Given, When, Then } = createBdd(test);

function key(world: World, name: string) {
  const held = world.keys.get(name);
  if (held === undefined)
    throw new Error(`no Given step made a key called "${name}"`);
  return held.api;
}

const scope = (name: string): Scope => {
  if (!isScope(name)) throw new Error(`"${name}" is no scope of the table`);
  return name;
};

Given(
  "{word} has an API key called {string} that may {string}",
  async ({ person, world }, persona: Persona, name: string, held: string) =>
    makeKey(world, world.keys, await person(persona), name, [scope(held)]),
);

Given(
  "{word} has an API key called {string} for {string} that may {string}",
  async (
    { person, world },
    persona: Persona,
    name: string,
    agent: string,
    held: string,
  ) =>
    makeKey(
      world,
      world.keys,
      await person(persona),
      name,
      [scope(held)],
      world.agent(agent).id,
    ),
);

Given(
  "{word} has revoked the API key {string}",
  async ({ person, world }, persona: Persona, name: string) =>
    (await person(persona)).api.apiKeys.revoke.mutate({
      id: world.keys.get(name)!.id,
    }),
);

When(
  "{word} looks at the agents with the key {string}",
  async ({ world }, _persona: Persona, name: string) => {
    world.outcome = await attempt(async () =>
      (await key(world, name).agents.list.query()).map((a) => a.name),
    );
  },
);

When(
  "{word} reads {string} with the key {string}",
  async ({ world }, _persona: Persona, agent: string, name: string) => {
    world.outcome = await attempt(async () => {
      const read = await key(world, name).agents.get.query({
        id: world.agent(agent).id,
      });
      return read ? [read.name] : [];
    });
  },
);

When(
  "{word} makes an agent called {string} with the key {string}",
  async ({ world }, persona: Persona, agent: string, name: string) => {
    world.outcome = await attempt(async () => {
      const made = await key(world, name).agents.create.mutate({
        name: world.unique(agent),
        templateId: mockTemplateId,
      });
      world.agents.set(agent, { owner: persona, name: made.name, id: made.id });
      world.made.push({ kind: "agent", owner: persona, id: made.id });
      return made;
    });
  },
);

When(
  "{word} describes {string} as {string} with the key {string}",
  async (
    { world },
    _persona: Persona,
    agent: string,
    description: string,
    name: string,
  ) => {
    world.outcome = await attempt(() =>
      key(world, name).agents.update.mutate({
        id: world.agent(agent).id,
        description: world.unique(description),
      }),
    );
  },
);

When(
  "{word} puts a file in {string} with the key {string}",
  async ({ world }, _persona: Persona, agent: string, name: string) => {
    world.outcome = await attempt(() =>
      key(world, name).files.upload.mutate({
        agentId: world.agent(agent).id,
        path: `${world.unique("notes")}.txt`,
        contentBase64: Buffer.from(world.unique("a note")).toString("base64"),
      }),
    );
  },
);

When(
  "{word} looks at the connections with the key {string}",
  async ({ world }, _persona: Persona, name: string) => {
    world.outcome = await attempt(async () =>
      (await key(world, name).connections.list.query()).map((c) => c.name),
    );
  },
);

When(
  "{word} makes an API key with the key {string}",
  async ({ world }, _persona: Persona, name: string) => {
    world.outcome = await attempt(() =>
      key(world, name).apiKeys.create.mutate({
        name: world.unique("another"),
        scopes: ["agent:read"],
      }),
    );
  },
);

When(
  "{word} makes an API key for {string} that may {string}",
  async ({ person, world }, persona: Persona, agent: string, held: string) => {
    const owner = await person(persona);
    world.outcome = await attempt(async () => {
      const made = await owner.api.apiKeys.create.mutate({
        name: world.unique("agent-key"),
        scopes: [scope(held)],
        agentId: world.agent(agent).id,
      });
      world.undo.push(() =>
        owner.api.apiKeys.revoke.mutate({ id: made.key.id }),
      );
      return made;
    });
  },
);

Then(
  "{word} is refused as not allowed",
  async ({ world }, _persona: Persona) => {
    expect(world.outcome?.refused, "the call was not refused").toBe(
      "FORBIDDEN",
    );
  },
);

Then(
  "{word} is refused as not signed in",
  async ({ world }, _persona: Persona) => {
    expect(world.outcome?.refused, "the call was not refused").toBe(
      "UNAUTHORIZED",
    );
  },
);

Then(
  "{word} is told the key may not hold that scope",
  async ({ world }, _persona: Persona) => {
    expect(world.outcome?.refused, "the key was made").toBe("BAD_REQUEST");
  },
);

Then(
  "{word} sees {string} through the key",
  async ({ world }, _persona: Persona, agent: string) => {
    expect(world.outcome?.refused).toBeUndefined();
    expect(world.outcome?.value).toContain(world.nameOf(agent));
  },
);

Then(
  "{word} sees the connection {string} through the key",
  async ({ world }, _persona: Persona, connection: string) => {
    expect(world.outcome?.refused).toBeUndefined();
    expect(world.outcome?.value).toContain(world.connection(connection).name);
  },
);

Then("the file is in {string}", async ({ world }, _agent: string) => {
  expect(world.outcome?.refused, "the upload was refused").toBeUndefined();
  expect(
    (world.outcome?.value as { mtimeMs?: number } | undefined)?.mtimeMs,
  ).toBeGreaterThan(0);
});

Then(
  "the API key {string} of {word} is revoked",
  async ({ world }, name: string, _persona: Persona) => {
    await expect
      .poll(
        async () =>
          (await attempt(() => key(world, name).agents.list.query())).refused,
      )
      .toBe("UNAUTHORIZED");
  },
);
