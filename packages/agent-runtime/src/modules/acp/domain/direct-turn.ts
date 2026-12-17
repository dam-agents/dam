import { isNonNullObject, SessionType } from "api-server-api";
import { pageConversationContract } from "./page-conversation-turn.js";

const DIRECT_SURFACES = new Set(["ui", "cli"]);

export function isDirectSurface(surface: string | null): boolean {
  return surface !== null && DIRECT_SURFACES.has(surface);
}

export function directTurnContract(): string {
  return [
    "<how-to-respond>",
    "This message didn't arrive from a messenger — someone is talking with " +
      "you directly here, and your reply text reaches them as you write it. " +
      "Answer in plain text.",
    "Don't answer it with a messenger tool — whichever ones your channel " +
      "gives you (reply, react, no_reply_needed, post, start_thread): they " +
      "belong to a messenger turn and deliver nothing here. Post to a " +
      "messenger on this turn only if you're asked to.",
    "</how-to-respond>",
  ].join("\n");
}

function isTextBlock(
  block: unknown,
): block is Record<string, unknown> & { type: "text"; text: string } {
  return (
    isNonNullObject(block) &&
    block.type === "text" &&
    typeof block.text === "string"
  );
}

function withContract(prompt: unknown[], contract: string): unknown[] {
  const first = prompt.findIndex(isTextBlock);
  if (first === -1) return [{ type: "text", text: contract }, ...prompt];
  return prompt.map((block, i) =>
    i === first && isTextBlock(block)
      ? { ...block, text: `${contract}\n\n${block.text}` }
      : block,
  );
}

function framed(frame: object, contract: string): object {
  if (!isNonNullObject(frame)) return frame;
  const params = frame.params;
  if (!isNonNullObject(params) || !Array.isArray(params.prompt)) return frame;
  return {
    ...frame,
    params: { ...params, prompt: withContract(params.prompt, contract) },
  };
}

export function frameDirectTurn(frame: object): object {
  return framed(frame, directTurnContract());
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the one block a prompt typed in the UI or the
 * CLI carries to the harness, chosen by its Session. A Page Conversation
 * keeps its key where a messenger's Session keeps its thread, so it gets its
 * own block in place of the how-to-respond contract, never both. A Session a
 * messenger thread holds gets the how-to-respond contract, and any other
 * Session gets the prompt as it was typed.
 */
export function frameDirectPrompt(
  frame: object,
  session:
    { type?: string; threadTs?: string; customTitle?: string } | undefined,
): object {
  if (session?.type === SessionType.PageConversation)
    return framed(frame, pageConversationContract(session));
  if (session?.threadTs !== undefined) return frameDirectTurn(frame);
  return frame;
}
