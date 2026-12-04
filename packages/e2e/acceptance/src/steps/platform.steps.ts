import { expect } from "@playwright/test";
import { createBdd } from "playwright-bdd";

import { mockTemplateId } from "../config.js";
import { test } from "../fixtures.js";
import type { Person, Persona } from "../people.js";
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

/** UNIT_BOUNDARY_DESCRIPTION: the agent to delete is named by its id when the example has made it already, and by its name when a later step makes it, as a sub-agent of this agent; the CLI then finds it among the agents this agent sees. */
Given(
  "{word} has a running agent called {string} that deletes {string} on the platform when it answers",
  async ({ setup, world }, persona: Persona, name: string, other: string) =>
    setup.runningAgent(persona, name, {
      shell: onThePlatform(
        `agent delete ${world.agents.get(other)?.id ?? world.unique(other)} --yes`,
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
  "{word} has a running agent called {string} that makes a sub-agent called {string} of its own on the platform when it answers",
  async ({ setup, world }, persona: Persona, name: string, made: string) =>
    setup.runningAgent(persona, name, {
      shell: onThePlatform(
        `agent create ${world.unique(made)} --template ${mockTemplateId} --sub-agent-of "$PLATFORM_AGENT_ID"`,
      ),
    }),
);

/** UNIT_BOUNDARY_DESCRIPTION: a sub-agent its parent's owner makes, as the parent would with its own key; it is deleted when the example ends. */
Given(
  "{string} has a sub-agent called {string}",
  async ({ person, world }, parent: string, name: string) => {
    const of = world.agent(parent);
    const owner = await person(of.owner);
    const made = await owner.api.agents.createSubAgent.mutate({
      parentId: of.id,
      name: world.unique(name),
      templateId: mockTemplateId,
    });
    world.agents.set(name, { owner: of.owner, name: made.name, id: made.id });
    world.made.push({ kind: "agent", owner: of.owner, id: made.id });
    world.note({
      step: "sub-agent made",
      parent,
      name: made.name,
      id: made.id,
    });
  },
);

/** UNIT_BOUNDARY_DESCRIPTION: the CLI command that makes a daily schedule on an agent, named by its id; inside the agent's machine its own id is `PLATFORM_AGENT_ID`. */
const scheduleOn = (agentRef: string, schedule: string) =>
  onThePlatform(
    `schedule create ${agentRef} --name ${schedule} --task "Say hi" --daily 03:00`,
  );

Given(
  "{word} has a running agent called {string} that makes a schedule called {string} for itself on the platform when it answers",
  async ({ setup, world }, persona: Persona, name: string, schedule: string) =>
    setup.runningAgent(persona, name, {
      shell: scheduleOn('"$PLATFORM_AGENT_ID"', world.unique(schedule)),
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
      shell: scheduleOn(world.agent(other).id, world.unique(schedule)),
    }),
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
  "the platform answers {string}",
  async ({ driver, person, world }, agent: string) =>
    driver.chat.expectAnswer(
      await person(world.agent(agent).owner),
      agent,
      `${exited} 0`,
    ),
);

Then(
  "{word} sees {string} answer with the name of {string}",
  async (
    { driver, person, world },
    persona: Persona,
    agent: string,
    named: string,
  ) =>
    driver.chat.expectAnswer(await person(persona), agent, world.nameOf(named)),
);

Then(
  "{word} sees {string} answer without the name of {string}",
  async (
    { driver, person, world },
    persona: Persona,
    agent: string,
    named: string,
  ) =>
    driver.chat.expectAnswerWithout(
      await person(persona),
      agent,
      world.nameOf(named),
    ),
);

/** UNIT_BOUNDARY_DESCRIPTION: the schedules called so on an agent, as its owner lists them; each one found is deleted when the example ends. */
async function schedulesCalled(
  owner: Person,
  world: World,
  agent: string,
  schedule: string,
) {
  const found = (
    await owner.api.schedules.list.query({ agentId: world.agent(agent).id })
  ).filter((s) => s.name === world.unique(schedule));
  for (const s of found)
    world.undo.push(() => owner.api.schedules.delete.mutate({ id: s.id }));
  return found;
}

Then(
  "{string} has a schedule called {string}",
  async ({ person, world }, agent: string, schedule: string) => {
    const owner = await person(world.agent(agent).owner);
    expect(await schedulesCalled(owner, world, agent, schedule)).toHaveLength(
      1,
    );
  },
);

Then(
  "{string} has no schedule called {string}",
  async ({ person, world }, agent: string, schedule: string) => {
    const owner = await person(world.agent(agent).owner);
    expect(await schedulesCalled(owner, world, agent, schedule)).toEqual([]);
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

Then(
  "{word} finds an agent called {string}",
  async ({ person, world }, persona: Persona, name: string) => {
    const owner = await person(persona);
    const made = (await owner.api.agents.list.query()).find(
      (a) => a.name === world.unique(name),
    );
    if (made !== undefined)
      world.made.push({ kind: "agent", owner: persona, id: made.id });
    expect(made, `${name} was not made`).toBeDefined();
  },
);
