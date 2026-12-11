import { expect } from "@playwright/test";
import { CREATE_SUB_AGENTS_SWITCH } from "api-server-api";
import { createBdd } from "playwright-bdd";

import { test } from "../fixtures.js";
import type { Persona } from "../people.js";
import { readAgentFile } from "../files.js";
import { idOf, inTheMachineOf, onThePlatform } from "../scripted.js";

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
  "{word} has a running agent called {string} with a running sub-agent called {string} that answers {string}",
  async (
    { setup },
    persona: Persona,
    name: string,
    sub: string,
    answer: string,
  ) => {
    await setup.runningAgent(persona, name);
    await setup.subAgent(name, sub, { running: true, answer });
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
  "{word} has an agent called {string} with a running sub-agent called {string}",
  async ({ setup }, persona: Persona, name: string, sub: string) => {
    await setup.agent(persona, name);
    await setup.subAgent(name, sub, { running: true });
  },
);

Given(
  "{word} has let {string} make sub-agents",
  async ({ given, person }, persona: Persona, agent: string) =>
    given.connections.switchOnKey(
      await person(persona),
      agent,
      CREATE_SUB_AGENTS_SWITCH,
    ),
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

/* UNIT_BOUNDARY_DESCRIPTION: the agent lists agents as the CLI's table, one short line per agent with its name. The mock answers with the end of a command's output only, and the JSON of one sub-agent, which carries every permission its parent has on it, is longer than that. */
Given(
  "{string} answers with the agents it sees on the platform",
  async ({ setup }, agent: string) =>
    setup.script(agent, onThePlatform("agent list")),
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

/* UNIT_BOUNDARY_DESCRIPTION: the agent hands another agent a prompt with the platform's CLI and answers with what it answered. */
Given(
  "{string} asks {string} to {string} on the platform when it answers",
  async ({ setup, world }, agent: string, other: string, prompt: string) =>
    setup.script(agent, (self) =>
      onThePlatform(
        `run ${idOf(world, other, agent, self)} -p "${world.unique(prompt)}"`,
      ),
    ),
);

/* UNIT_BOUNDARY_DESCRIPTION: the agent reads the newest session of another agent with the platform's CLI: the list is oldest first, so its last row. */
Given(
  "{string} reads the last answer of {string} on the platform when it answers",
  async ({ setup, world }, agent: string, other: string) =>
    setup.script(agent, (self) => {
      const id = idOf(world, other, agent, self);
      return onThePlatform(
        `session show ${id} "$(dam session list ${id} | tail -n 1 | cut -d ' ' -f 1)"`,
      );
    }),
);

/* UNIT_BOUNDARY_DESCRIPTION: the agent enters another agent's machine and writes a file in its home. The file's name and text are unique to the run, so a warm agent's file from an earlier run is never read as this one's. */
Given(
  "{string} writes {string} to {string} in {string} on the platform when it answers",
  async (
    { setup, world },
    agent: string,
    text: string,
    file: string,
    other: string,
  ) =>
    setup.script(agent, (self) =>
      inTheMachineOf(
        idOf(world, other, agent, self),
        `printf %s ${world.unique(text)} > ${world.unique(file)}`,
      ),
    ),
);

/* UNIT_BOUNDARY_DESCRIPTION: the agent's owner reads the file in the agent's home. The write happens while the scripted agent answers, so the read waits for it. */
Then(
  "{string} has a file {string} that reads {string}",
  async ({ person, world }, agent: string, file: string, text: string) => {
    const record = world.agent(agent);
    const owner = await person(record.owner);
    await expect
      .poll(
        async () => {
          const read = await readAgentFile(
            owner,
            record.id,
            world.unique(file),
          );
          world.note({ step: "file read", agent, file, read });
          return read.content;
        },
        { timeout: 120_000 },
      )
      .toBe(world.unique(text));
  },
);

Then(
  "{string} has no file {string}",
  async ({ person, world }, agent: string, file: string) => {
    const record = world.agent(agent);
    const owner = await person(record.owner);
    const read = await readAgentFile(owner, record.id, world.unique(file));
    world.note({ step: "file read", agent, file, read });
    expect(read).toEqual({ code: "NOT_FOUND" });
  },
);

Given(
  "{string} puts {string} to sleep on the platform when it answers",
  async ({ setup, world }, agent: string, other: string) =>
    setup.script(agent, (self) =>
      onThePlatform(`agent sleep ${idOf(world, other, agent, self)}`),
    ),
);

Given(
  "{string} enables {string} on the platform when it answers",
  async ({ setup, world }, agent: string, other: string) =>
    setup.script(agent, (self) =>
      onThePlatform(`agent enable ${idOf(world, other, agent, self)}`),
    ),
);

Given(
  "{word} has disabled {string}",
  async ({ person, world }, persona: Persona, agent: string) => {
    const owner = await person(persona);
    await owner.api.agents.setDisabled.mutate({
      id: world.agent(agent).id,
      disabled: true,
    });
  },
);

Then(
  "{word} sees {string} asleep",
  async ({ person, world }, persona: Persona, agent: string) => {
    const owner = await person(persona);
    const id = world.agent(agent).id;
    await expect
      .poll(async () => (await owner.api.agents.get.query({ id })).state, {
        timeout: 120_000,
        message: `${agent} did not go to sleep`,
      })
      .toBe("hibernated");
  },
);

Then(
  "{word} sees {string} disabled",
  async ({ person, world }, persona: Persona, agent: string) => {
    const owner = await person(persona);
    const read = await owner.api.agents.get.query({
      id: world.agent(agent).id,
    });
    expect(read.disabled, `${agent} is not disabled`).toBe(true);
  },
);
