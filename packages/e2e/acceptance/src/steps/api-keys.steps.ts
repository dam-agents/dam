import { expect } from "@playwright/test";
import { createBdd } from "playwright-bdd";

import { mockTemplateId } from "../config.js";
import { test } from "../fixtures.js";
import { attempt, keyRefusal, makeKey, permission } from "../keys.js";
import type { Person, Persona } from "../people.js";
import { nightly } from "../schedules.js";
import type { World } from "../world.js";

const { Given, When, Then } = createBdd(test);

function key(world: World, name: string) {
  const held = world.keys.get(name);
  if (held === undefined)
    throw new Error(`no Given step made a key called "${name}"`);
  return held.api;
}

async function tryKey(
  world: World,
  owner: Person,
  scope: string,
  agentId?: string,
) {
  world.outcome = await attempt(async () => {
    const made = await owner.api.apiKeys.create.mutate({
      name: world.unique("refused"),
      scopes: [permission(scope)],
      ...(agentId === undefined ? {} : { agentId }),
    });
    world.undo.push(() => owner.api.apiKeys.revoke.mutate({ id: made.key.id }));
    return made;
  });
}

function expectTold(world: World, text: string) {
  expect(world.outcome?.refused, "the key was made").toBe("BAD_REQUEST");
  expect(world.outcome?.message).toContain(text);
}

Given(
  "{word} has an API key called {string} that may {string}",
  async ({ person, world }, persona: Persona, name: string, scope: string) =>
    makeKey(world, world.keys, await person(persona), name, [
      permission(scope),
    ]),
);

Given(
  "{word} has an API key called {string} for {string} that may {string} there",
  async (
    { person, world },
    persona: Persona,
    name: string,
    agent: string,
    scope: string,
  ) =>
    makeKey(
      world,
      world.keys,
      await person(persona),
      name,
      [permission(scope)],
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
    world.outcome = await attempt(() =>
      key(world, name).agents.get.query({ id: world.agent(agent).id }),
    );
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
  "{word} puts the tool approval of {string} back to its default with the key {string}",
  async ({ world }, _persona: Persona, agent: string, name: string) => {
    world.outcome = await attempt(() =>
      key(world, name).harnessConfig.setToolApproval.mutate({
        agentId: world.agent(agent).id,
        toolApproval: null,
      }),
    );
  },
);

When(
  "{word} makes a schedule called {string} on {string} with the key {string}",
  async (
    { world },
    _persona: Persona,
    schedule: string,
    agent: string,
    name: string,
  ) => {
    world.outcome = await attempt(() =>
      nightly.make(world, key(world, name), world.agent(agent).id, schedule),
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
  "{word} grants {string} to {string} with the key {string}",
  async (
    { world },
    _persona: Persona,
    connection: string,
    agent: string,
    name: string,
  ) => {
    world.outcome = await attempt(() =>
      key(world, name).connections.updateAgentConnections.mutate({
        agentId: world.agent(agent).id,
        grant: [world.connection(connection).id],
        revoke: [],
      }),
    );
  },
);

When(
  "{word} makes an API key with the key {string}",
  async ({ world }, _persona: Persona, name: string) => {
    world.outcome = await attempt(() =>
      key(world, name).apiKeys.create.mutate({
        name: world.unique("another"),
        scopes: ["agents:read"],
      }),
    );
  },
);

When(
  "{word} makes an API key for {string} that may {string} there",
  async ({ person, world }, persona: Persona, agent: string, scope: string) =>
    tryKey(world, await person(persona), scope, world.agent(agent).id),
);

When(
  "{word} makes an API key that may {string}",
  async ({ person, world }, persona: Persona, scope: string) =>
    tryKey(world, await person(persona), scope),
);

Then("{word} is not refused", async ({ world }, _persona: Persona) => {
  expect(world.outcome?.refused, world.outcome?.message).toBeUndefined();
});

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
  "{word} is told an agent may never hold {string}",
  async ({ world }, _persona: Persona, scope: string) =>
    expectTold(world, keyRefusal.agentMayNeverHold(scope)),
);

Then(
  "{word} is told only a person signed in may use {string}",
  async ({ world }, _persona: Persona, scope: string) =>
    expectTold(world, keyRefusal.onlyPersonSignedIn(scope)),
);

Then(
  "{string} is described as {string}",
  async ({ person, world }, agent: string, description: string) => {
    expect(world.outcome?.refused, "the change was refused").toBeUndefined();
    const { owner, id } = world.agent(agent);
    const described = await (await person(owner)).api.agents.get.query({ id });
    expect(described.description).toBe(world.unique(description));
  },
);

Then(
  "{word} is told there is no agent called {string}",
  async ({ world }, _persona: Persona, _agent: string) => {
    expect(world.outcome?.refused, "the agent was found").toBe("NOT_FOUND");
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
  async ({ person, world }, name: string, persona: Persona) => {
    const owner = await person(persona);
    const id = world.keys.get(name)!.id;
    await expect
      .poll(async () =>
        (await owner.api.apiKeys.list.query()).some((k) => k.id === id),
      )
      .toBe(false);
  },
);
