import {
  ASSISTANT_LEARN_LINE,
  assistantGreetingOpening,
  assistantIdeas,
} from "api-server-api";
import type { ChannelBlock } from "./channel-blocks.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: A reply that offers one button opening a page in
 * the browser. A link button posts nothing back that the platform acts on: the
 * sign-in the page runs is what proves who pressed it.
 */
export function linkButtonReply(args: {
  text: string;
  label: string;
  url: string;
}): ChannelBlock[] {
  return [
    { type: "section", text: { type: "mrkdwn", text: args.text } },
    {
      type: "actions",
      elements: [
        {
          type: "button",
          action_id: "platform-link",
          text: { type: "plain_text", text: args.label },
          url: args.url,
          style: "primary",
        },
      ],
    },
  ];
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The web chat's greeting as the assistant's first
 * post in a Slack DM: the same opening and the same ideas, each idea a choice
 * button whose value is the message the web chat's pill would fill in, so a
 * click reaches the assistant as that request.
 */
export function assistantDmGreeting(args: {
  firstName: string | null;
  assistantName: string;
  brandName: string;
}): { text: string; blocks: ChannelBlock[] } {
  const opening = assistantGreetingOpening(args);
  return {
    text: `${opening} ${ASSISTANT_LEARN_LINE}`,
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: opening } },
      { type: "section", text: { type: "mrkdwn", text: ASSISTANT_LEARN_LINE } },
      {
        type: "actions",
        elements: assistantIdeas(args.brandName).map((idea) => ({
          type: "button",
          text: { type: "plain_text", text: idea.label },
          value: idea.text,
        })),
      },
    ],
  };
}
