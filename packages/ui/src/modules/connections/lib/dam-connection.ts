import { DAM_TEMPLATE_ID } from "api-server-api";

/**
 * UNIT_BOUNDARY_DESCRIPTION: what the web app says about the Connection an
 * Agent reaches this install through. An Agent holds it as itself, so adding
 * it warns of nothing, and the app offers no way to make an Agent act as its
 * owner. For an Agent that does, by a grant made before or outside the app,
 * every surface that shares the Agent with editors or binds it to a chat says
 * the same thing: whoever drives the Agent acts as the owner.
 */
export const isDamConnection = (connection: { templateId: string }): boolean =>
  connection.templateId === DAM_TEMPLATE_ID;

/* UNIT_BOUNDARY_DESCRIPTION: whether a grant lets the Agent act as its owner on this install: a grant of that Connection with no scope of its own. A grant with the Agent's own scope reaches the platform with the Agent's own key. */
export const grantActsAsOwner = (
  connection: { templateId: string },
  scope: unknown,
): boolean => isDamConnection(connection) && scope === undefined;

/* UNIT_BOUNDARY_DESCRIPTION: whether an Agent holds it, as far as a page can tell: `unknown` is a library that has not arrived or a read that failed, and every warning treats it as held, because a warning that is wrong costs a sentence and one that is missing costs an account. */
export type DamHold = "held" | "not-held" | "unknown";

export const damHoldWarns = (hold: DamHold): boolean => hold !== "not-held";

export function damActsAsYou(brand: string): string {
  return `Acts as you on ${brand}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: the platform Connection's line where no one Agent's grant is in view, on the Connections page and on a card an Agent does not hold: an Agent that gets it acts as itself, and acting as the owner is a choice the owner makes for one Agent. */
export function damAgentsActAsThemselves(brand: string): string {
  return `Agents act as themselves on ${brand}`;
}

export function damActsAsItself(brand: string): string {
  return `Acts as itself on ${brand}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: the platform Connection's own scope for one Agent: the Agent holds an API key of its own, which reads that Agent, manages its schedules and its sub-agents, and runs work in and deletes those sub-agents on the platform. */
export const ACTS_AS_ITSELF_SCOPE = { kind: "platform", reach: "own" } as const;

export function damAudienceSentence(brand: string, audience: string): string {
  return `This agent holds the ${brand} connection, so ${audience} can act as you on ${brand}.`;
}
