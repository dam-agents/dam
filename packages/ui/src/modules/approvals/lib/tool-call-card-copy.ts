import {
  type McpToolCallPayload,
  messageVerb,
  placeOf,
  type SlackMessageCall,
  targetName,
  type TemplateToolCall,
  templateToolCallOf,
  toolCallObject,
} from "api-server-api";
import { match } from "ts-pattern";

import { formatDateTime } from "../../../lib/format-time.js";

export interface ToolCallAnswerCopy {
  label: string;
  done: string;
}

export interface ToolCallCardCopy {
  title: { verb: string; object: string | null };
  subtitle: string;
  stamps: readonly string[];
  allow: ToolCallAnswerCopy;
  deny: ToolCallAnswerCopy;
}

export interface ToolCallCardContext {
  agentName: string;
  actor: string;
  accountLabel: string | null;
}

const scheduledTime = (at: Date): string =>
  formatDateTime(at, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });

function messageStamps(
  call: TemplateToolCall,
  message: SlackMessageCall,
): string[] {
  const when = match(message.delivery)
    .with({ kind: "post" }, () => "Goes out now")
    .with({ kind: "scheduled" }, ({ at }) => `Goes out ${scheduledTime(at)}`)
    .with({ kind: "draft" }, () => "Saved as a draft, not sent")
    .exhaustive();
  return [
    when,
    ...(message.threadTs !== null ? ["In a thread"] : []),
    ...(message.alsoToChannel ? ["Also sent to the conversation"] : []),
  ];
}

function answers(
  call: TemplateToolCall,
  context: ToolCallCardContext,
): { allow: ToolCallAnswerCopy; deny: ToolCallAnswerCopy } {
  const { message } = call;
  const place = message ? ` ${placeOf(message)}` : "";
  const told = `${context.agentName} was told.`;
  return match(call.verb)
    .with("post", () => ({
      allow: {
        label: "Allow once",
        done: `Posted${place} as ${context.actor}`,
      },
      deny: { label: "Deny", done: `Not posted. ${told}` },
    }))
    .with("schedule", () => ({
      allow: {
        label: "Allow once",
        done:
          message?.delivery.kind === "scheduled"
            ? `Scheduled for ${scheduledTime(message.delivery.at)}${place}`
            : "Scheduled",
      },
      deny: { label: "Deny", done: `Not scheduled. ${told}` },
    }))
    .with("draft", () => ({
      allow: { label: "Allow once", done: `Saved as a draft${place}` },
      deny: { label: "Deny", done: `Not saved. ${told}` },
    }))
    .exhaustive();
}

const onConnection = (
  payload: McpToolCallPayload,
  context: ToolCallCardContext,
): string => `On ${payload.connectionName}, as ${context.actor}`;

function templateCopy(
  payload: McpToolCallPayload,
  call: TemplateToolCall,
  context: ToolCallCardContext,
): ToolCallCardCopy {
  const { message } = call;
  return {
    title: message
      ? {
          verb: `wants to ${messageVerb(call, message)}`,
          object: targetName(message),
        }
      : { verb: `wants to ${call.action}`, object: null },
    subtitle:
      context.actor === "you" && context.accountLabel
        ? `As you, ${context.accountLabel}`
        : onConnection(payload, context),
    stamps: message ? messageStamps(call, message) : [],
    ...answers(call, context),
  };
}

// UNIT_BOUNDARY_DESCRIPTION: the words of a tool-call approval card, the same in the chat and on Home. The title says who wants to do what where ("Standup writer wants to post in #launch-team"), the line under it the account the call acts as, the stamps when and how a message goes out, and the line the card shows after the answer. The buttons are "Allow once" / "Deny", as on every other approval, so the same answer has the same words; the title names the action. A call held for an Ask once rule is the exception: its answer is remembered, so the buttons are "Allow" / "Deny" and the line after the answer says it is remembered. `actor` is "you" for the owner and the owner's email for an Agent Editor, since the call runs with the owner's Connection.
export function toolCallCardCopy(
  payload: McpToolCallPayload,
  context: ToolCallCardContext,
): ToolCallCardCopy {
  const copy = toolCallCardCopyOf(payload, context);
  if ((payload.askOnceRules?.length ?? 0) === 0) return copy;
  return {
    ...copy,
    allow: {
      label: "Allow",
      done: `Allowed, and remembered: ${toolCallObject(payload)}`,
    },
    deny: {
      label: "Deny",
      done: `Denied, and remembered. ${context.agentName} was told.`,
    },
  };
}

function toolCallCardCopyOf(
  payload: McpToolCallPayload,
  context: ToolCallCardContext,
): ToolCallCardCopy {
  const call = templateToolCallOf(payload);
  if (call) return templateCopy(payload, call, context);
  return {
    title: { verb: "wants to use", object: toolCallObject(payload) },
    subtitle: onConnection(payload, context),
    stamps: [],
    allow: {
      label: "Allow once",
      done: `Allowed once: ${toolCallObject(payload)}`,
    },
    deny: { label: "Deny", done: `Denied. ${context.agentName} was told.` },
  };
}
