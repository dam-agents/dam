import { DAM_TEMPLATE_ID } from "api-server-api";

/**
 * UNIT_BOUNDARY_DESCRIPTION: what the web app says about the Connection that
 * lets an Agent drive this install as its owner. Every surface that grants it,
 * shares the Agent with editors, or binds it to a chat says the same thing:
 * whoever drives the Agent acts as the owner.
 */
export const isDamConnection = (connection: { templateId: string }): boolean =>
  connection.templateId === DAM_TEMPLATE_ID;

/* UNIT_BOUNDARY_DESCRIPTION: whether a grant lets the Agent act as its owner on this install: a grant of that Connection with no scope of its own. A grant with the Agent's own scope reaches the platform with the Agent's own key. */
export const grantActsAsOwner = (
  connection: { templateId: string },
  scope: unknown,
): boolean => isDamConnection(connection) && scope === undefined;

/* UNIT_BOUNDARY_DESCRIPTION: the Connection that drives this install is on offer only while the person's own flag says so: with it off the catalog offers neither the template nor a grant of the Connection an owner already holds, while that Connection, its grants, its rotation and its deletion keep working. */
export const damConnectionOffered = (
  flags: { damConnection?: boolean } | undefined,
): boolean => flags?.damConnection === true;

export function canGrantConnection(
  offered: boolean,
  connection: { templateId: string },
): boolean {
  return offered || !isDamConnection(connection);
}

/* UNIT_BOUNDARY_DESCRIPTION: whether an Agent holds it, as far as a page can tell: `unknown` is a library that has not arrived or a read that failed, and every warning treats it as held, because a warning that is wrong costs a sentence and one that is missing costs an account. */
export type DamHold = "held" | "not-held" | "unknown";

export const damHoldWarns = (hold: DamHold): boolean => hold !== "not-held";

export function damActsAsYou(brand: string): string {
  return `Acts as you on ${brand}`;
}

export function damActsAsItself(brand: string): string {
  return `Acts as itself on ${brand}`;
}

export function damActsAsItselfSentence(brand: string, agent: string): string {
  return `Uses a key of its own. It can see its own settings, sessions and artifacts on ${brand}, but can't change anything. ${brand}'s activity log shows ${agent}, not you.`;
}

export function damActsAsYouSentence(brand: string, agent: string): string {
  return `Uses your key. It can do anything you can on ${brand}, and so can anyone who can chat with ${agent} or drive it.`;
}

/* UNIT_BOUNDARY_DESCRIPTION: the platform Connection's own scope for one Agent, the only one there is so far: the Agent reaches the platform with an API key of its own that reads only itself. */
export const ACTS_AS_ITSELF_SCOPE = { kind: "platform", reach: "own" } as const;

export function damAudienceSentence(brand: string, audience: string): string {
  return `This agent holds the ${brand} connection, so ${audience} can act as you on ${brand}.`;
}

export function damGrantSentence(brand: string): string {
  return `This lets the agent act as you on ${brand}, and anyone who can drive it too.`;
}

/* UNIT_BOUNDARY_DESCRIPTION: what the confirmation before a grant says when the Connection being granted is the one that drives this install. A Connection the Agent already holds is a different warning, said by its own sentence. */
export function damPreGrantSentence(
  brand: string,
  connection: { templateId?: string } | undefined,
): string | null {
  return connection?.templateId === DAM_TEMPLATE_ID
    ? damGrantSentence(brand)
    : null;
}
