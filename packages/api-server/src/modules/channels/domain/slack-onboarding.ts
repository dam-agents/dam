import {
  ASSISTANT_LEARN_LINE,
  assistantGreetingOpening,
  assistantIdeas,
} from "api-server-api";
import type { SlackBlock } from "../infrastructure/slack-gateway.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The two buttons the platform puts in front of
 * someone in Slack — the one that starts onboarding and the ones that pick an
 * idea — are the platform's own, so their identifiers are ours and never an
 * agent's: a card an agent posts can carry neither, because the card check
 * writes its own identifiers over every element it is given.
 */
export const ONBOARD_GET_STARTED_ACTION = "dam:onboard:get-started";
export const ONBOARD_BIND_ACTION = "dam:onboard:bind";
const ONBOARD_IDEA_PREFIX = "dam:onboard:idea:";

export function onboardIdeaAction(index: number): string {
  return `${ONBOARD_IDEA_PREFIX}${index}`;
}

export function onboardIdeaIndex(actionId: string): number | null {
  if (!actionId.startsWith(ONBOARD_IDEA_PREFIX)) return null;
  const index = Number(actionId.slice(ONBOARD_IDEA_PREFIX.length));
  return Number.isInteger(index) && index >= 0 ? index : null;
}

function plain(text: string): Record<string, unknown> {
  return { type: "plain_text", text: text.slice(0, 75) };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A button that opens a page and posts nothing back:
 * the person leaves Slack for the browser, and Slack tells the platform nothing
 * about it — the flow the page completes is what proves who came back.
 */
export function linkButton(args: {
  actionId: string;
  label: string;
  url: string;
}): SlackBlock {
  return {
    type: "actions",
    elements: [
      {
        type: "button",
        action_id: args.actionId,
        text: plain(args.label),
        url: args.url,
        style: "primary",
      },
    ],
  };
}

export function onboardingReply(args: {
  text: string;
  actionId: string;
  label: string;
  url: string;
}): SlackBlock[] {
  return [
    { type: "section", text: { type: "mrkdwn", text: args.text } },
    linkButton({
      actionId: args.actionId,
      label: args.label,
      url: args.url,
    }),
  ];
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The greeting a person meets in their DM once their
 * assistant is connected: the web chat's own opening in the assistant's voice,
 * and the ideas that chat offers as buttons. An idea's text is the message the
 * person would have sent, so a click asks for exactly what the pill in the web
 * chat fills the composer with.
 */
export function assistantDmGreeting(args: {
  firstName: string | null;
  assistantName: string;
  brandName: string;
}): { text: string; blocks: SlackBlock[] } {
  const opening = assistantGreetingOpening({
    firstName: args.firstName,
    assistantName: args.assistantName,
    brandName: args.brandName,
  });
  const ideas = assistantIdeas(args.brandName);
  return {
    text: `${opening} ${ASSISTANT_LEARN_LINE}`,
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: opening } },
      { type: "section", text: { type: "mrkdwn", text: ASSISTANT_LEARN_LINE } },
      {
        type: "actions",
        elements: ideas.map((idea, index) => ({
          type: "button",
          action_id: onboardIdeaAction(index),
          text: plain(idea.label),
          value: idea.text,
        })),
      },
    ],
  };
}
