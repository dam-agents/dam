import { expect } from "@playwright/test";
import {
  type Account,
  acceptTerms,
  type ApiClient,
  createRefreshingApiClient,
  tokenSource,
} from "e2e-shared";

import { accountPassword, accountSlots, mockTemplateId } from "./config.js";

export const personas = ["Ada", "Ben", "Jo", "Kim"] as const;

/** UNIT_BOUNDARY_DESCRIPTION: the persona who has never accepted the Terms of Use: nothing in the suite accepts them for Kim. */
const newcomer = "Kim";

const providerTemplateId = "openai";

export type Persona = (typeof personas)[number];

export interface Person {
  persona: Persona;
  account: Account;
  token: () => Promise<string>;
  api: ApiClient;
  acceptedTerms: boolean;
}

/** UNIT_BOUNDARY_DESCRIPTION: the email in a person's access token, by which an owner names them an Agent Editor. An Editor List matches only a verified email, so a token whose email is missing or not verified fails here and says so, instead of later as an agent that was never shared. */
export async function emailOf(person: Person): Promise<string> {
  const claims = JSON.parse(
    Buffer.from((await person.token()).split(".")[1], "base64url").toString(
      "utf8",
    ),
  ) as { email?: unknown; email_verified?: unknown };
  if (typeof claims.email !== "string" || claims.email_verified !== true)
    throw new Error(
      `${person.account.username} signs in with no verified email (email ${String(claims.email)}, email_verified ${String(claims.email_verified)}): an Agent Editor matches only a verified one`,
    );
  return claims.email.trim().toLowerCase();
}

function accountOf(persona: Persona, slot: number): Account {
  if (slot >= accountSlots)
    throw new Error(
      `worker slot ${slot} has no accounts: the install provisions ${accountSlots} slots (helm/values-e2e.yaml)`,
    );
  return {
    username: `acceptance-${persona.toLowerCase()}-${slot}`,
    password: accountPassword,
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: deletes one of the persona's Agents, or finds it gone already: one the previous worker's cleanup was still removing is not found by the time its turn comes, and that is what the cleanup wants. Any other failure still fails. */
async function deleteUnlessGone(api: ApiClient, id: string): Promise<void> {
  try {
    await api.agents.delete.mutate({ id });
  } catch (error) {
    const code = (error as { data?: { code?: string } }).data?.code;
    if (code !== "NOT_FOUND") throw error;
  }
}

async function leaveNoAssistant(api: ApiClient): Promise<void> {
  const deadline = Date.now() + 60_000;
  let state = await api.assistants.state.query();
  while ((state === null || !state.ready) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    state = await api.assistants.state.query();
  }
  if (state !== null) await deleteUnlessGone(api, state.agentId);
}

function warmPrefix(persona: Persona): string {
  return `acceptance warm agent ${persona} `;
}

function warmMarker(persona: Persona, index: number): string {
  return `${warmPrefix(persona)}${index}`;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: a persona of the examples, signed in as an account of its own worker slot. Kim, the newcomer, gets a token and nothing else, so the Terms gate stands for Kim in every example. Any other persona's first use in a worker accepts the Terms, takes away the assistant that accepting them makes, as the e2e suite does for its shared account, connects a model provider, which the web UI needs before it lets a person write to an Agent and which every Agent made afterwards gets as its default, and deletes every Agent but the warm ones its slot keeps across workers, so each example starts from an owner with nothing but what its Given steps make.
 */
export async function preparePerson(
  persona: Persona,
  slot: number,
): Promise<Person> {
  const account = accountOf(persona, slot);
  const token = tokenSource(account);
  const api = createRefreshingApiClient(token);
  if (persona === newcomer)
    return { persona, account, token, api, acceptedTerms: false };
  await acceptTerms(api);
  await leaveNoAssistant(api);
  if (
    !(await api.connections.list.query()).some(
      (c) => c.templateId === providerTemplateId,
    )
  )
    await api.connections.create.mutate({
      templateId: providerTemplateId,
      name: providerTemplateId,
      authKind: "header",
      value: "sk-acceptance-dummy-key",
    });
  const isWarm = (description: string | undefined) =>
    description?.startsWith(warmPrefix(persona)) ?? false;
  for (const agent of await api.agents.list.query())
    if (!isWarm(agent.description)) await deleteUnlessGone(api, agent.id);
  await expect
    .poll(
      async () =>
        (await api.agents.list.query()).filter((a) => !isWarm(a.description))
          .length,
      {
        timeout: 120_000,
        intervals: [2_000],
        message: `${account.username} still owns Agents from an earlier run`,
      },
    )
    .toBe(0);
  return { persona, account, token, api, acceptedTerms: true };
}

/** UNIT_BOUNDARY_DESCRIPTION: the warm mock Agent of a persona's slot at one index: the one an earlier run kept, else a new one. It answers before the Agent runs, so a boot that does not finish still leaves the Agent recorded, and the next example waits for that Agent instead of making another. */
export async function warmMockAgent(
  person: Person,
  index: number,
): Promise<string> {
  const marker = warmMarker(person.persona, index);
  const kept = (await person.api.agents.list.query()).find(
    (a) => a.description === marker,
  );
  if (kept !== undefined) return kept.id;
  const created = await person.api.agents.create.mutate({
    name: `warm-${person.account.username}-${index}`,
    description: marker,
    templateId: mockTemplateId,
  });
  return created.id;
}
