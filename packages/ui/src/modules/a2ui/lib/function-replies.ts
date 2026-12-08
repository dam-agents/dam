import type {
  A2uiConversation,
  FunctionResponse,
} from "api-server-api/chat-forms";

import type { Message } from "../../../types.js";
import { parseUserText } from "./prompts.js";

export const MAX_AUTOMATIC_REPLIES = 3;

export interface SurfaceAnswer {
  surfaceId: string;
  at: number;
}

export interface UserRepliesSummary {
  answers: readonly SurfaceAnswer[];
  answeredCalls: ReadonlySet<string>;
  trailingAutomaticReplies: number;
}

function userText(message: Message): string {
  return message.parts
    .flatMap((part) => (part.kind === "text" ? [part.text] : []))
    .join("\n");
}

export function summarizeUserReplies(
  messages: readonly Message[],
): UserRepliesSummary {
  const answers: SurfaceAnswer[] = [];
  const answeredCalls = new Set<string>();
  let trailingAutomaticReplies = 0;

  for (let at = 0; at < messages.length; at += 1) {
    const message = messages[at];
    if (message.role !== "user") continue;
    const parsed = parseUserText(userText(message));
    let responseCount = 0;
    for (const rendererMessage of parsed.messages) {
      if ("action" in rendererMessage) {
        answers.push({ surfaceId: rendererMessage.action.surfaceId, at });
      } else if ("rendererFunctionResponse" in rendererMessage) {
        answeredCalls.add(
          rendererMessage.rendererFunctionResponse.functionCallId,
        );
        responseCount += 1;
      }
    }
    const automatic =
      parsed.text === "" &&
      parsed.messages.length > 0 &&
      responseCount === parsed.messages.length;
    trailingAutomaticReplies = automatic ? trailingAutomaticReplies + 1 : 0;
  }

  return { answers, answeredCalls, trailingAutomaticReplies };
}

export function pendingResponses(
  conversation: A2uiConversation,
  liveMessageId: string | null,
  answered: ReadonlySet<string>,
): FunctionResponse[] {
  if (liveMessageId === null) return [];
  return [...conversation.blocks.values()]
    .filter((block) => block.messageId === liveMessageId)
    .flatMap((block) => block.functionCalls)
    .map((call) => call.response)
    .filter((response) => !answered.has(response.functionCallId));
}
