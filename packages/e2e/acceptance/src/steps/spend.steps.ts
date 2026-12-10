import { expect } from "@playwright/test";
import { createBdd } from "playwright-bdd";
import {
  connectionEgressPlaceholder,
  PLATFORM_REFUSAL_HEADER,
} from "api-server-api";

import { promptWhenSettled } from "../acp.js";
import { test } from "../fixtures.js";
import type { Person, Persona } from "../people.js";
import type { World } from "../world.js";

const { Given, Then } = createBdd(test);

/** UNIT_BOUNDARY_DESCRIPTION: the host that answers the examples' model calls in place of Anthropic's: an echo service, which sends a call's own body back, and with it the usage the call states. The agent's gateway meters a provider Connection's calls to it as that provider's, so the usage in the reply is what the platform records and prices. */
const MODEL_PROVIDER_HOST = "httpbingo.org";

/** UNIT_BOUNDARY_DESCRIPTION: the model the calls name and its price on Anthropic's list, one dollar a million input tokens, so a call that states a million input tokens and no output costs one dollar exactly. */
const PRICED_MODEL = "claude-haiku-4-5";
const INPUT_TOKENS_PER_DOLLAR = 1_000_000;

const MICROS_PER_DOLLAR = 1_000_000;

/** UNIT_BOUNDARY_DESCRIPTION: one model call the mock makes in its machine on every turn, as a harness does, through the agent's gateway with the Connection's placeholder: a Messages call that costs the dollars it names. The answer is `model call`, the status and the platform's refusal header, then the reply's body when the call did not go through. */
function modelCall(world: World, connection: string, dollars: number): string {
  const { id, host } = world.connection(connection);
  if (host === undefined)
    throw new Error(`${connection} is no model provider an example calls`);
  const body = JSON.stringify({
    model: PRICED_MODEL,
    max_tokens: 1,
    messages: [{ role: "user", content: "hello" }],
    usage: {
      input_tokens: dollars * INPUT_TOKENS_PER_DOLLAR,
      output_tokens: 0,
    },
  });
  return [
    `code=$(curl -sS --max-time 30 -o /tmp/model-reply -w '%{http_code} %header{${PLATFORM_REFUSAL_HEADER}}'`,
    `-H 'content-type: application/json' -H 'x-api-key: ${connectionEgressPlaceholder(id)}'`,
    `--data '${body}' https://${host}/anything/v1/messages 2>&1);`,
    `echo "model call $code"; case "$code" in 200*) ;; *) head -c 500 /tmp/model-reply ;; esac`,
  ].join(" ");
}

/** UNIT_BOUNDARY_DESCRIPTION: what the agent spent in dollars today as its owner reads it: its own calls and those it pays for, a sub-agent's included. */
async function spentToday(owner: Person, agentId: string): Promise<number> {
  const { spent } = await owner.api.spend.status.query({ agentId });
  return spent.find((total) => total.unit === "usd")?.costMicros ?? 0;
}

/** UNIT_BOUNDARY_DESCRIPTION: the least of what the agent's ledger and every dollar limit that counts its calls have counted today, so a call shows here only once the check that refuses calls at a limit counts it too. */
async function countedToday(owner: Person, agentId: string): Promise<number> {
  const { spent, limits } = await owner.api.spend.status.query({ agentId });
  return Math.min(
    spent.find((total) => total.unit === "usd")?.costMicros ?? 0,
    ...limits
      .filter((limit) => limit.unit === "usd")
      .map((limit) => limit.spentMicros),
  );
}

Given(
  "{word} has a model provider called {string}",
  async ({ setup }, persona: Persona, name: string) =>
    setup.connection(persona, name, {
      provider: "anthropic",
      host: MODEL_PROVIDER_HOST,
    }),
);

Given(
  "{word} has a running agent called {string} that has spent nothing today",
  async ({ setup }, persona: Persona, name: string) =>
    setup.agent(persona, name, { running: true }),
);

Given(
  "{string} makes a model call that costs {int} dollar(s) on {string} when it answers",
  async (
    { setup, world },
    agent: string,
    dollars: number,
    connection: string,
  ) => setup.script(agent, modelCall(world, connection, dollars)),
);

/* UNIT_BOUNDARY_DESCRIPTION: the agent made the call in a turn of its own, and the step waits until the call counts, so the next call the example makes meets every limit with this one counted. The command stays the agent's script for its next turns. */
Given(
  "{string} has made a model call that costs {int} dollar(s) on {string}",
  async (
    { setup, person, world },
    agent: string,
    dollars: number,
    connection: string,
  ) => {
    await setup.script(agent, modelCall(world, connection, dollars));
    const record = world.agent(agent);
    const owner = await person(record.owner);
    const text = "make a model call";
    const turn = await promptWhenSettled(
      record.id,
      await owner.token(),
      world.unique(text),
    );
    world.opened(record.owner, agent, text, turn.sessionId);
    world.note({ step: "model call made", agent, reply: turn.reply });
    expect(turn.reply, `${agent}'s model call did not go through`).toContain(
      "model call 200",
    );
    await expect
      .poll(async () => countedToday(owner, record.id), {
        timeout: 60_000,
        message: `${agent}'s model call of ${String(dollars)} dollars never counted`,
      })
      .toBeGreaterThanOrEqual(dollars * MICROS_PER_DOLLAR);
  },
);

/* UNIT_BOUNDARY_DESCRIPTION: the spend record reaches the platform after the turn ends, so the read is repeated until the spend is the one expected. */
Then(
  "{word} sees that {string} spent {int} dollar(s) today",
  async (
    { person, world },
    persona: Persona,
    agent: string,
    dollars: number,
  ) => {
    const owner = await person(persona);
    await expect
      .poll(async () => spentToday(owner, world.agent(agent).id), {
        timeout: 60_000,
        message: `${agent} never spent ${String(dollars)} dollars today`,
      })
      .toBe(dollars * MICROS_PER_DOLLAR);
  },
);

/* UNIT_BOUNDARY_DESCRIPTION: the agent's gateway answered the call itself, with the platform's refusal of a call at a spend limit, so the call never reached the provider. */
Then(
  "the model call of {string} is refused at a spend limit",
  async ({ driver, person, world }, agent: string) => {
    const owner = await person(world.agent(agent).owner);
    await driver.chat.expectAnswer(owner, agent, "model call 429 spend");
    await driver.chat.expectAnswer(owner, agent, "Spend quota exceeded");
  },
);
