import { expect } from "@playwright/test";
import { createBdd } from "playwright-bdd";

import { ruleOf } from "../egress.js";
import { test } from "../fixtures.js";
import type { Person, Persona } from "../people.js";
import { idOf, onThePlatform } from "../scripted.js";
import type { World } from "../world.js";

const { Given, When, Then } = createBdd(test);

/** UNIT_BOUNDARY_DESCRIPTION: the commands that grant an agent a connection, and take one from it, with the platform's CLI. Both name the agent and the connection by id, so the platform decides, and not a name the CLI could not find. */
const grants = (connectionId: string, agentId: string) =>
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
  "{string} grants the connection {string} to {string} on the platform when it answers",
  async ({ setup, world }, agent: string, connection: string, other: string) =>
    setup.script(agent, (self) =>
      grants(world.connection(connection).id, idOf(world, other, agent, self)),
    ),
);

/* UNIT_BOUNDARY_DESCRIPTION: the agent granted the connection itself, with its own key: the step scripts the command, has the agent's owner send it one message, and waits until the other agent holds the connection. An agent the platform refuses fails the step. */
Given(
  "{string} has granted the connection {string} to {string}",
  async (
    { setup, person, world },
    agent: string,
    connection: string,
    other: string,
  ) => {
    const acting = world.agent(agent);
    const owner = await person(acting.owner);
    const connectionId = world.connection(connection).id;
    const agentId = world.agent(other).id;
    await setup.script(agent, (self) =>
      grants(connectionId, idOf(world, other, agent, self)),
    );
    await setup.session(acting.owner, agent, `grant ${connection} to ${other}`);
    await expect
      .poll(
        async () =>
          (
            await owner.api.connections.getAgentConnections.query({ agentId })
          ).connections.map((grant) => grant.connectionId),
        {
          timeout: 60_000,
          message: `${agent} never granted ${connection} to ${other}`,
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

/* UNIT_BOUNDARY_DESCRIPTION: a connection may be taken while an agent answers, so the read is repeated until the agent holds no model provider. */
Then(
  "{string} holds no model provider",
  async ({ person, world }, agent: string) => {
    const record = world.agent(agent);
    const owner = await person(record.owner);
    await expect
      .poll(async () => providersOf(owner, record.id), {
        timeout: 60_000,
        message: `${agent} still holds a model provider`,
      })
      .toEqual([]);
  },
);

/** UNIT_BOUNDARY_DESCRIPTION: the tool access that asks before every tool call of an MCP connection, the read tools and all others alike, with no tool set apart. */
const asksEveryCall = { read: "ask", write: "ask", overrides: {} } as const;

/* UNIT_BOUNDARY_DESCRIPTION: the owner, signed in, sets the tool access of the agent's grant. The connection is deleted when the example ends, and its grants with it. */
const setsToAskEachCall = async (
  owner: Person,
  world: World,
  agent: string,
  connection: string,
): Promise<void> => {
  await owner.api.connections.setGrantToolAccess.mutate({
    agentId: world.agent(agent).id,
    connectionId: world.connection(connection).id,
    access: asksEveryCall,
  });
};

Given(
  "{word} has set {string} to ask before each tool call of {string}",
  async (
    { person, world },
    persona: Persona,
    agent: string,
    connection: string,
  ) => setsToAskEachCall(await person(persona), world, agent, connection),
);

When(
  "{word} sets {string} to ask before each tool call of {string}",
  async (
    { person, world },
    persona: Persona,
    agent: string,
    connection: string,
  ) => setsToAskEachCall(await person(persona), world, agent, connection),
);

/* UNIT_BOUNDARY_DESCRIPTION: the refusal names the parent as the Agent that does not hold the connection, so a grant refused for any other reason fails the step. */
Then(
  "{word} is refused, because {string} does not hold the connection",
  async ({ driver, person, world }, persona: Persona, parent: string) =>
    driver.connections.expectGrantRefused(
      await person(persona),
      new RegExp(`${world.agent(parent).id} does not hold`),
    ),
);

/* UNIT_BOUNDARY_DESCRIPTION: the grant may be written while an agent answers, so the read is repeated until the agent's grant of the connection stores tool access that asks before every call. */
Then(
  "{string} asks before each tool call of {string}",
  async ({ person, world }, agent: string, connection: string) => {
    const record = world.agent(agent);
    const owner = await person(record.owner);
    const connectionId = world.connection(connection).id;
    await expect
      .poll(
        async () =>
          (
            await owner.api.connections.getAgentConnections.query({
              agentId: record.id,
            })
          ).connections.find((grant) => grant.connectionId === connectionId)
            ?.toolAccess,
        {
          timeout: 60_000,
          message: `${agent} never held ${connection} asking before each tool call`,
        },
      )
      .toEqual(asksEveryCall);
  },
);

/** UNIT_BOUNDARY_DESCRIPTION: the commands that copy an agent's network rules for one host to another agent, write a rule in the agent's own words, and remove one rule. Each names the agents and rules by id, and passes --yes because no terminal answers the CLI's gateway restart question in a machine. */
const copiesRules = (host: string, agentId: string) =>
  onThePlatform(`network copy ${agentId} --host '${host}' --yes`);
const writesRule = (method: string, host: string, agentId: string) =>
  onThePlatform(
    `network create ${agentId} --host '${host}' --method ${method} --yes`,
  );
const removesRule = (ruleId: string) =>
  onThePlatform(`network revoke ${ruleId} --yes`);

const EVERY_HOST = "*";

/** UNIT_BOUNDARY_DESCRIPTION: the agent's rules for one host, as its owner reads them. */
async function rulesFor(owner: Person, agentId: string, host: string) {
  return (await owner.api.egressRules.listForAgent.query({ agentId })).filter(
    (rule) => rule.host === host,
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the owner, signed in, writes the rule on the agent. Only the rule is written: these examples read which rules an agent holds and what the platform refuses, so no request is sent through the agent's gateway, and the agent need not run. */
async function ownerWrites(
  { person, world }: { person: (p: Persona) => Promise<Person>; world: World },
  agent: string,
  rule: { host: string; method: string },
  verdict: "allow" | "deny",
) {
  const record = world.agent(agent);
  const owner = await person(record.owner);
  const made = await owner.api.egressRules.create.mutate({
    agentId: record.id,
    host: rule.host,
    method: rule.method,
    pathPattern: "*",
    verdict,
  });
  world.undo.push(async () => {
    await owner.api.egressRules.revoke.mutate({ id: made.id });
  });
  world.note({ step: "rule written", agent, rule: made });
}

Given(
  "{string} may make {string} requests to {string}",
  async ({ person, world }, agent: string, method: string, host: string) =>
    ownerWrites({ person, world }, agent, { host, method }, "allow"),
);

Given(
  "{string} may make any request to {string}",
  async ({ person, world }, agent: string, host: string) =>
    ownerWrites({ person, world }, agent, { host, method: "*" }, "allow"),
);

Given(
  "{string} may make any request to every host",
  async ({ person, world }, agent: string) =>
    ownerWrites(
      { person, world },
      agent,
      { host: EVERY_HOST, method: "*" },
      "allow",
    ),
);

Given(
  "{string} may not make {string} requests to {string}",
  async ({ person, world }, agent: string, method: string, host: string) =>
    ownerWrites({ person, world }, agent, { host, method }, "deny"),
);

Given(
  "{string} copies its network rules for {string} to {string} on the platform when it answers",
  async ({ setup, world }, agent: string, host: string, other: string) =>
    setup.script(agent, (self) =>
      copiesRules(host, idOf(world, other, agent, self)),
    ),
);

Given(
  "{string} copies its network rules for every host to {string} on the platform when it answers",
  async ({ setup, world }, agent: string, other: string) =>
    setup.script(agent, (self) =>
      copiesRules(EVERY_HOST, idOf(world, other, agent, self)),
    ),
);

Given(
  "{string} allows {string} requests to {string} for {string} on the platform when it answers",
  async (
    { setup, world },
    agent: string,
    method: string,
    host: string,
    other: string,
  ) =>
    setup.script(agent, (self) =>
      writesRule(method, host, idOf(world, other, agent, self)),
    ),
);

/* UNIT_BOUNDARY_DESCRIPTION: the rules are read when the step runs, so the script removes, one command each, every rule the other agent holds for the host at that moment, the denies with the allows. An agent with no rule there fails the step, since the example would then show nothing. */
Given(
  "{string} takes the network rules for {string} from {string} on the platform when it answers",
  async (
    { setup, person, world },
    agent: string,
    host: string,
    other: string,
  ) => {
    const record = world.agent(other);
    const rules = await rulesFor(await person(record.owner), record.id, host);
    world.note({ step: "rules read", agent: other, host, rules });
    expect(rules, `${other} holds a rule for ${host}`).not.toHaveLength(0);
    await setup.script(agent, () =>
      rules.map((rule) => removesRule(rule.id)).join("; "),
    );
  },
);

/* UNIT_BOUNDARY_DESCRIPTION: the rule may be written while an agent answers, so the read is repeated until the deny shows. */
Then(
  "{word} sees {string} denied {string} requests to {string}",
  async (
    { person, world },
    persona: Persona,
    agent: string,
    method: string,
    pattern: string,
  ) => {
    const { host, pathPattern } = ruleOf(pattern);
    const owner = await person(persona);
    await expect
      .poll(
        async () =>
          (await rulesFor(owner, world.agent(agent).id, host)).some(
            (rule) =>
              rule.verdict === "deny" &&
              rule.method === method &&
              rule.pathPattern === pathPattern,
          ),
        { timeout: 60_000, message: `${agent} holds no deny of ${method}` },
      )
      .toBe(true);
  },
);

/* UNIT_BOUNDARY_DESCRIPTION: a rule may be removed while an agent answers, so the read is repeated until the host holds no rule of any verdict. */
async function expectNoRule(
  { person, world }: { person: (p: Persona) => Promise<Person>; world: World },
  persona: Persona,
  agent: string,
  host: string,
) {
  const owner = await person(persona);
  await expect
    .poll(async () => rulesFor(owner, world.agent(agent).id, host), {
      timeout: 60_000,
      message: `${agent} still holds a rule for ${host}`,
    })
    .toEqual([]);
}

Then(
  "{word} sees that {string} holds no rule for {string}",
  async ({ person, world }, persona: Persona, agent: string, host: string) =>
    expectNoRule({ person, world }, persona, agent, host),
);

Then(
  "{word} sees that {string} holds no rule for every host",
  async ({ person, world }, persona: Persona, agent: string) =>
    expectNoRule({ person, world }, persona, agent, EVERY_HOST),
);

/** UNIT_BOUNDARY_DESCRIPTION: the commands that set and clear an agent's daily spend limit across providers, with the platform's CLI. Both name the agent by id, so the platform decides. */
const setsLimit = (dollars: number, agentId: string) =>
  onThePlatform(`spend limit set ${agentId} --usd ${String(dollars)}`);
const clearsLimit = (agentId: string) =>
  onThePlatform(`spend limit clear ${agentId}`);

/** UNIT_BOUNDARY_DESCRIPTION: the agent's own daily spend limit across providers in dollars, as its owner reads it, or null when it has none. The limits of a sub-agent's parent, which the same read lists, are not its own. */
async function ownLimitOf(owner: Person, agentId: string) {
  const own = (await owner.api.spend.status.query({ agentId })).limits.find(
    ({ scope }) => scope.kind === "agent" && scope.agentId === agentId,
  );
  return own ? own.amountMicros / 1_000_000 : null;
}

/* UNIT_BOUNDARY_DESCRIPTION: the owner, signed in, sets the limit. The agent may be one that other examples use too, so the limit is cleared when the example ends. */
Given(
  "{word} has set a daily spend limit of {int} dollar(s) for {string}",
  async (
    { person, world },
    persona: Persona,
    dollars: number,
    agent: string,
  ) => {
    const owner = await person(persona);
    const scope = { kind: "agent" as const, agentId: world.agent(agent).id };
    await owner.api.spend.setLimit.mutate({
      scope,
      amountMicros: dollars * 1_000_000,
    });
    world.undo.push(async () => {
      await owner.api.spend.setLimit.mutate({ scope, amountMicros: null });
    });
  },
);

Given(
  "{string} sets a daily spend limit of {int} dollars for {string} on the platform when it answers",
  async ({ setup, world }, agent: string, dollars: number, other: string) =>
    setup.script(agent, (self) =>
      setsLimit(dollars, idOf(world, other, agent, self)),
    ),
);

Given(
  "{string} clears the daily spend limit of {string} on the platform when it answers",
  async ({ setup, world }, agent: string, other: string) =>
    setup.script(agent, (self) => clearsLimit(idOf(world, other, agent, self))),
);

/* UNIT_BOUNDARY_DESCRIPTION: an agent may set or clear the limit while it answers, so the read is repeated until the limit is the one expected. */
async function expectOwnLimit(
  { person, world }: { person: (p: Persona) => Promise<Person>; world: World },
  agent: string,
  dollars: number | null,
) {
  const record = world.agent(agent);
  const owner = await person(record.owner);
  await expect
    .poll(async () => ownLimitOf(owner, record.id), {
      timeout: 60_000,
      message: `${agent} never had ${dollars === null ? "no spend limit" : `a spend limit of ${String(dollars)} dollars`}`,
    })
    .toBe(dollars);
}

Then(
  "{string} has a daily spend limit of {int} dollars",
  async ({ person, world }, agent: string, dollars: number) =>
    expectOwnLimit({ person, world }, agent, dollars),
);

Then(
  "{string} has no spend limit of its own",
  async ({ person, world }, agent: string) =>
    expectOwnLimit({ person, world }, agent, null),
);
