import { expect } from "@playwright/test";
import { createBdd } from "playwright-bdd";

import type { Driver } from "../drivers/driver.js";
import { requestOf, ruleOf } from "../egress.js";
import { test } from "../fixtures.js";
import { attempt } from "../keys.js";
import type { Person, Persona } from "../people.js";
import type { World } from "../world.js";

const { Given, When, Then } = createBdd(test);

/** UNIT_BOUNDARY_DESCRIPTION: reads "X-Note: hello" as a header's name and value. */
function headerOf(text: string): { name: string; value: string } {
  const colon = text.indexOf(":");
  return {
    name: text.slice(0, colon).trim(),
    value: text.slice(colon + 1).trim(),
  };
}

function heldAgent(world: World): string {
  const [agent] = world.held.keys();
  if (agent === undefined) throw new Error("no agent holds a request");
  return agent;
}

Given(
  "{word} has allowed {string} requests to {string} for {string}",
  async (
    { setup },
    persona: Persona,
    method: string,
    pattern: string,
    agent: string,
  ) => setup.rule(persona, agent, { method, ...ruleOf(pattern) }, "allow"),
);

Given(
  "{word} has denied {string} requests to {string} for {string}",
  async (
    { setup },
    persona: Persona,
    method: string,
    pattern: string,
    agent: string,
  ) => setup.rule(persona, agent, { method, ...ruleOf(pattern) }, "deny"),
);

/* UNIT_BOUNDARY_DESCRIPTION: the owner removes the rule that lets an agent reach all of a host, as the rule a connection brings for its host does. A host with no such rule fails the step, since the example would then show nothing. */
Given(
  "{word} has removed the rule for {string} from {string}",
  async ({ person, world }, persona: Persona, host: string, agent: string) => {
    const owner = await person(persona);
    const agentId = world.agent(agent).id;
    const rule = (await owner.api.egressRules.listForAgent.query({ agentId }))
      .filter((r) => r.verdict === "allow" && r.host === host)
      .find((r) => r.method === "*" && r.pathPattern === "*");
    world.note({ step: "rule removed", agent, host, rule });
    expect(rule, `${agent} has no rule for all of ${host}`).toBeDefined();
    await owner.api.egressRules.revoke.mutate({ id: rule!.id });
  },
);

Given(
  "{word} has network approvals in the chat turned on",
  async ({ setup }, persona: Persona) =>
    setup.flag(persona, "chat-network-approvals"),
);

Given(
  "{string} is waiting for {word}'s verdict on {string}",
  async ({ setup }, agent: string, _persona: Persona, request: string) =>
    setup.hold(agent, request.split(/\s+/)[1]!, 1),
);

Given(
  "{string} is waiting for {word}'s verdict on a post of {string} to {string}",
  async (
    { setup },
    agent: string,
    _persona: Persona,
    body: string,
    url: string,
  ) => setup.hold(agent, url, 1, { method: "POST", body }),
);

Given(
  "{string} has requested {string} twice, waiting for {word}'s verdict",
  async ({ setup }, agent: string, url: string, _persona: Persona) =>
    setup.hold(agent, url, 2),
);

When(
  "{word} allows {string} requests to {string} for {string}",
  async (
    { driver, person, world },
    persona: Persona,
    method: string,
    pattern: string,
    agent: string,
  ) => {
    const { host, pathPattern } = ruleOf(pattern);
    const owner = await person(persona);
    world.outcome = await attempt(() =>
      driver.egress.allow(owner, agent, method, host, pathPattern),
    );
    // UNIT_BOUNDARY_DESCRIPTION: a refusal for lack of a permission is an answer an example may be about, so it is kept for a Then step; any other refusal is a failure of the step.
    if (world.outcome.refused && world.outcome.refused !== "FORBIDDEN")
      throw new Error(world.outcome.message);
  },
);

When(
  "{word} turns web search control off for {string}",
  async ({ person, world }, persona: Persona, agent: string) => {
    const owner = await person(persona);
    world.outcome = await attempt(() =>
      owner.api.agents.setWebSearchControl.mutate({
        id: world.agent(agent).id,
        webSearchControl: false,
      }),
    );
  },
);

When(
  "{word} asks {string} to post {string} to {string} with the header {string}",
  async (
    { setup },
    _persona: Persona,
    agent: string,
    body: string,
    url: string,
    header: string,
  ) => {
    const { name, value } = headerOf(header);
    await setup.hold(agent, url, 1, {
      method: "POST",
      headers: { [name]: value },
      body,
    });
  },
);

When(
  "{word} asks {string} to post {int} KiB of text to {string}",
  async (
    { setup },
    _persona: Persona,
    agent: string,
    kib: number,
    url: string,
  ) =>
    setup.fetch(agent, url, { method: "POST", body: "a".repeat(kib * 1024) }),
);

When(
  "{word} allows that request once",
  async ({ driver, person, world }, persona: Persona) =>
    driver.egress.answer(await person(persona), heldAgent(world), "once"),
);

/* UNIT_BOUNDARY_DESCRIPTION: an answer that stays can write a rule on any agent of the example, a sub-agent's parent included, so every rule it wrote is revoked when the example ends. */
async function answerForGood(
  driver: Driver,
  world: World,
  owner: Person,
  verdict: "always" | "never",
): Promise<void> {
  const rulesNow = async () =>
    (
      await Promise.all(
        [...world.agents.values()].map(({ id }) =>
          owner.api.egressRules.listForAgent.query({ agentId: id }),
        ),
      )
    ).flat();
  const known = new Set((await rulesNow()).map((r) => r.id));
  world.undo.push(async () => {
    for (const r of await rulesNow())
      if (!known.has(r.id))
        await owner.api.egressRules.revoke.mutate({ id: r.id });
  });
  await driver.egress.answer(owner, heldAgent(world), verdict);
}

When(
  "{word} always allows that request",
  async ({ driver, person, world }, persona: Persona) =>
    answerForGood(driver, world, await person(persona), "always"),
);

When(
  "{word} always denies that request",
  async ({ driver, person, world }, persona: Persona) =>
    answerForGood(driver, world, await person(persona), "never"),
);

When(
  "{word} opens the chat with {string}",
  async ({ driver, person }, persona: Persona, agent: string) =>
    driver.egress.openChat(await person(persona), agent),
);

When(
  "{word} allows that request once in the chat with {string}",
  async ({ driver, person }, persona: Persona, agent: string) =>
    driver.egress.answerOnceInChat(await person(persona), agent),
);

Then(
  "{word} sees {string} allowed {string} requests to {string}",
  async (
    { driver, person },
    persona: Persona,
    agent: string,
    method: string,
    pattern: string,
  ) =>
    driver.egress.expectRule(
      await person(persona),
      agent,
      { method, ...ruleOf(pattern), verdict: "allow" },
      true,
    ),
);

/* UNIT_BOUNDARY_DESCRIPTION: the rule may be written while an agent answers, so the read is repeated until the rule shows. */
Then(
  "{word} sees {string} allowed all requests to {string}",
  async ({ driver, person }, persona: Persona, agent: string, host: string) => {
    const someone = await person(persona);
    await expect(() =>
      driver.egress.expectRule(
        someone,
        agent,
        { method: "*", host, pathPattern: "*", verdict: "allow" },
        true,
      ),
    ).toPass({ timeout: 60_000 });
  },
);

Then(
  "{word} sees no rule of {string} for {string}",
  async (
    { driver, person },
    persona: Persona,
    agent: string,
    request: string,
  ) => {
    const { method, host, path } = requestOf(request);
    const someone = await person(persona);
    for (const verdict of ["allow", "deny"])
      await driver.egress.expectRule(
        someone,
        agent,
        { method, host, pathPattern: path, verdict },
        false,
      );
  },
);

Then(
  "{word} sees no rule of {string} for all of {string}",
  async ({ driver, person }, persona: Persona, agent: string, host: string) =>
    driver.egress.expectRule(
      await person(persona),
      agent,
      { method: "*", host, pathPattern: "*", verdict: "allow" },
      false,
    ),
);

Then(
  "{word} sees a waiting network approval of {string} for {string}",
  async (
    { driver, person },
    persona: Persona,
    agent: string,
    request: string,
  ) =>
    driver.egress.expectWaiting(
      await person(persona),
      agent,
      requestOf(request),
    ),
);

Then(
  "{word} sees that allowing {string} for {string} allows it for {string} too",
  async (
    { driver, person },
    persona: Persona,
    request: string,
    agent: string,
    parent: string,
  ) =>
    driver.egress.expectForParent(
      await person(persona),
      agent,
      requestOf(request),
      parent,
    ),
);

Then(
  "that approval shows the header {string} and the body {string}",
  async ({ driver, person, world }, header: string, body: string) => {
    const agent = heldAgent(world);
    const held = world.held.get(agent)!;
    await driver.egress.expectContent(
      await person(world.agent(agent).owner),
      agent,
      requestOf(`POST ${held.url}`),
      headerOf(header),
      body,
    );
  },
);

Then(
  "{word} sees that {string} was refused, because the request is too large to show",
  async ({ world }, _persona: Persona, agent: string) => {
    const got = world.fetched.get(agent);
    expect(got, `${agent} made no request`).toBeDefined();
    expect(got!.status).toBe(413);
    expect(got!.body).toContain("cannot be shown whole");
  },
);

Then(
  "{word} is refused, because {string} is restricted",
  async ({ person, world }, persona: Persona, agent: string) => {
    expect(world.outcome?.refused, "the call was not refused").toBe(
      "FORBIDDEN",
    );
    const owner = await person(persona);
    expect(
      (await owner.api.agents.get.query({ id: world.agent(agent).id }))
        .restricted,
    ).toBe(true);
  },
);

Then(
  "{word} sees no waiting network approval of {string}",
  async ({ driver, person }, persona: Persona, agent: string) =>
    driver.egress.expectWaiting(await person(persona), agent, undefined),
);

Then(
  "{word} sees in the chat that {string} waits for {string}",
  async (
    { driver, person },
    persona: Persona,
    agent: string,
    request: string,
  ) =>
    driver.egress.expectWaitingInChat(
      await person(persona),
      agent,
      requestOf(request),
    ),
);

Then(
  "the waiting request of {string} gets status {int}",
  async ({ world }, agent: string, status: number) => {
    const held = world.held.get(agent);
    expect(held, `${agent} holds no request`).toBeDefined();
    expect((await held!.results[0])?.status).toBe(status);
  },
);

Then(
  "both requests of {string} get status {int}",
  async ({ world }, agent: string, status: number) => {
    const held = world.held.get(agent);
    expect(held, `${agent} holds no request`).toBeDefined();
    const results = await Promise.all(held!.results);
    expect(results.map((r) => r.status)).toEqual([status, status]);
  },
);

Then(
  "one request of {string} gets status {int} and the other is refused with status {int} saying its answer was already used",
  async ({ world }, agent: string, status: number, refused: number) => {
    const held = world.held.get(agent);
    expect(held, `${agent} holds no request`).toBeDefined();
    const results = await Promise.all(held!.results);
    expect(results.map((r) => r.status).sort()).toEqual(
      [status, refused].sort(),
    );
    const refusal = results.find((r) => r.status === refused)!;
    expect(refusal.body).toContain("was already made with that answer");
  },
);

Then(
  "{word} sees that {string} was refused by the rule denying {string} requests to {string}",
  async (
    { driver, person },
    persona: Persona,
    agent: string,
    method: string,
    pattern: string,
  ) => {
    const { host, pathPattern } = ruleOf(pattern);
    const owner = await person(persona);
    await driver.chat.expectAnswer(owner, agent, "Blocked by network rule");
    await driver.chat.expectAnswer(
      owner,
      agent,
      `deny ${host}, method ${method}, path ${pathPattern}`,
    );
  },
);

Then(
  "{word} sees that {string} was refused by its parent's rule denying {string} requests to {string}",
  async (
    { driver, person },
    persona: Persona,
    agent: string,
    method: string,
    pattern: string,
  ) => {
    const { host, pathPattern } = ruleOf(pattern);
    await driver.chat.expectAnswer(
      await person(persona),
      agent,
      `The network rule "deny ${host}, method ${method}, path ${pathPattern}" of its parent refuses this request`,
    );
  },
);
