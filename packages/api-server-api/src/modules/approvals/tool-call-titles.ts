import { match } from "ts-pattern";

import type {
  SlackMessageCall,
  TemplateToolCall,
} from "./tool-call-renderers.js";

export const targetName = (message: SlackMessageCall): string =>
  message.target.label ?? message.target.id;

const isPerson = (message: SlackMessageCall): boolean =>
  message.target.kind === "person";

export function threadPlace(message: SlackMessageCall): string | null {
  if (message.threadTs === null) return null;
  return isPerson(message) ? "in a thread with" : "in a thread in";
}

export function placeOf(message: SlackMessageCall): string {
  const thread = threadPlace(message);
  if (thread) return `${thread} ${targetName(message)}`;
  return `${isPerson(message) ? "to" : "in"} ${targetName(message)}`;
}

// UNIT_BOUNDARY_DESCRIPTION: the verb of a tool-call title for a message a Template renders, which the web's approval card and the owner's Slack card both put between the agent and the target ("Standup writer wants to post in #launch-team"): a post, a scheduled message or a draft, as a reply in a thread, a direct message to a person, or a message in a conversation. It names no time, so a scheduled message's time stays with the caller that formats it.
export function messageVerb(
  call: TemplateToolCall,
  message: SlackMessageCall,
): string {
  const thread = threadPlace(message);
  const person = isPerson(message);
  return match(call.verb)
    .with("post", () =>
      thread
        ? `reply ${thread}`
        : person
          ? "send a direct message to"
          : "post in",
    )
    .with("schedule", () =>
      thread
        ? `schedule a reply ${thread}`
        : person
          ? "schedule a direct message to"
          : "schedule a post in",
    )
    .with("draft", () =>
      thread
        ? `save a draft reply ${thread}`
        : person
          ? "save a draft direct message to"
          : "save a draft in",
    )
    .exhaustive();
}
