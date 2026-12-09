import { expect } from "@playwright/test";
import { createBdd } from "playwright-bdd";

import { test } from "../fixtures.js";
import type { Person, Persona } from "../people.js";
import { idOf, onThePlatform } from "../scripted.js";

const { Given, When, Then } = createBdd(test);

/** UNIT_BOUNDARY_DESCRIPTION: the commands that give an agent a connection, and take one from it, with the platform's CLI. Both name the agent and the connection by id, so the platform decides, and not a name the CLI could not find. */
const gives = (connectionId: string, agentId: string) =>
  onThePlatform(`connection grant ${agentId} --connection ${connectionId}`);
const takes = (connectionId: string, agentId: string) =>
  onThePlatform(`connection revoke ${agentId} --connection ${connectionId}`);

/** UNIT_BOUNDARY_DESCRIPTION: the connections an agent holds that are model providers, as its owner reads them. */
async function providersOf(owner: Person, agentId: string): Promise<string[]> {
  return (
    await owner.api.connections.getAgentConnections.query({ agentId })
  ).connections
    .filter((grant) => grant.connection?.provider !== undefined)
    .map((grant) => grant.connectionId);
}

Given(
  "{string} gives the connection {string} to {string} on the platform when it answers",
  async ({ setup, world }, agent: string, connection: string, other: string) =>
    setup.script(agent, (self) =>
      gives(world.connection(connection).id, idOf(world, other, agent, self)),
    ),
);

/* UNIT_BOUNDARY_DESCRIPTION: the agent gave the connection itself, with its own key: the step scripts the command, has the agent's owner send it one message, and waits until the other agent holds the connection. An agent the platform refuses fails the step. */
Given(
  "{string} has given the connection {string} to {string}",
  async (
    { setup, person, world },
    agent: string,
    connection: string,
    other: string,
  ) => {
    const giver = world.agent(agent);
    const owner = await person(giver.owner);
    const connectionId = world.connection(connection).id;
    const agentId = world.agent(other).id;
    await setup.script(agent, (self) =>
      gives(connectionId, idOf(world, other, agent, self)),
    );
    await setup.session(giver.owner, agent, `give ${connection} to ${other}`);
    await expect
      .poll(
        async () =>
          (
            await owner.api.connections.getAgentConnections.query({ agentId })
          ).connections.map((grant) => grant.connectionId),
        {
          timeout: 60_000,
          message: `${agent} never gave ${connection} to ${other}`,
        },
      )
      .toContain(connectionId);
  },
);

Given(
  "{string} takes the connection {string} from {string} on the platform when it answers",
  async ({ setup, world }, agent: string, connection: string, other: string) =>
    setup.script(agent, (self) =>
      takes(world.connection(connection).id, idOf(world, other, agent, self)),
    ),
);

/* UNIT_BOUNDARY_DESCRIPTION: the provider is read when the step runs, so the command names the one model provider the other agent holds at that moment. */
Given(
  "{string} takes its model provider from {string} on the platform when it answers",
  async ({ setup, person, world }, agent: string, other: string) => {
    const record = world.agent(other);
    const providers = await providersOf(await person(record.owner), record.id);
    world.note({ step: "providers read", agent: other, providers });
    expect(providers, `${other} holds one model provider`).toHaveLength(1);
    await setup.script(agent, (self) =>
      takes(providers[0]!, idOf(world, other, agent, self)),
    );
  },
);

When(
  "{word} takes the connection {string} from {string}",
  async (
    { driver, person },
    persona: Persona,
    connection: string,
    agent: string,
  ) => driver.connections.take(await person(persona), connection, agent),
);

Then(
  "{string} holds a model provider",
  async ({ person, world }, agent: string) => {
    const record = world.agent(agent);
    const providers = await providersOf(await person(record.owner), record.id);
    world.note({ step: "providers read", agent, providers });
    expect(providers, `${agent} holds no model provider`).not.toHaveLength(0);
  },
);

/* UNIT_BOUNDARY_DESCRIPTION: the refusal says whose grants bounded the gift and which connection that agent lacks, so a call refused for any other reason, such as a key with no permission on the agent, fails the step. */
Then(
  "{word} is told that {string} does not hold {string}",
  async ({ world }, _persona: Persona, agent: string, connection: string) => {
    expect(world.outcome?.message).toContain(
      `${world.agent(agent).id} does not hold "${world.connection(connection).name}"`,
    );
  },
);
