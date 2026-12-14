import {
  chatFormAnnouncementOf,
  chatFormFixPrompt,
  checkChatForm,
  hasA2uiBlock,
  type ChatFormAnnouncement,
} from "api-server-api/chat-forms";

const REPLY_TEXT_CAP = 1024 * 1024;

export interface ChatFormFix {
  attempt: number;
  prompt: string;
}

export interface ChatFormTurnEnd {
  stopReason: string | null;
  failed: boolean;
  nextPromptWaiting: boolean;
}

export interface ChatFormChecks {
  start(sessionId: string, turnId: string, prompt: unknown): void;
  text(turnId: string, text: string, messageId?: string): void;
  breakText(turnId: string): void;
  end(turnId: string, end: ChatFormTurnEnd): ChatFormFix | null;
  forget(sessionId: string): void;
  clear(): void;
}

function promptText(prompt: unknown): string {
  if (!Array.isArray(prompt)) return "";
  return prompt
    .flatMap((block: unknown) => {
      const { type, text } = (block ?? {}) as {
        type?: unknown;
        text?: unknown;
      };
      return type === "text" && typeof text === "string" ? [text] : [];
    })
    .join("\n\n");
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: checks the chat forms in the reply to every
 * prompt turn whose prompt announced the renderer capabilities, with the same
 * check the chat replays a form with, so a broken form goes back to the agent
 * instead of to the user. A turn the user stopped, one that failed, and one
 * with a prompt already waiting behind it are left alone: the user has moved
 * on. The fix prompt counts its attempt in its own text, and after
 * MAX_CHAT_FORM_FIXES fixes the last one asks for plain text and announces no
 * capabilities, so the reply to it is never checked and the loop ends. The
 * reply is kept as the text parts the chat shows each on its own: a tool call,
 * a thought or an image between two texts, or a new message id, starts a new
 * part, so a form cut in two by one fails the check.
 */
export function createChatFormChecks(): ChatFormChecks {
  const turns = new Map<
    string,
    {
      sessionId: string;
      announcement: ChatFormAnnouncement;
      parts: string[];
      length: number;
      partOpen: boolean;
      messageId: string | undefined;
      cut: boolean;
    }
  >();

  return {
    start(sessionId, turnId, prompt) {
      const announcement = chatFormAnnouncementOf(promptText(prompt));
      if (announcement !== null)
        turns.set(turnId, {
          sessionId,
          announcement,
          parts: [],
          length: 0,
          partOpen: false,
          messageId: undefined,
          cut: false,
        });
    },

    text(turnId, text, messageId) {
      const turn = turns.get(turnId);
      if (turn === undefined || turn.cut || text === "") return;
      if (turn.length + text.length > REPLY_TEXT_CAP) {
        turn.cut = true;
        return;
      }
      const sameMessage =
        messageId === undefined ||
        turn.messageId === undefined ||
        messageId === turn.messageId;
      if (turn.partOpen && sameMessage)
        turn.parts[turn.parts.length - 1] += text;
      else turn.parts.push(text);
      turn.partOpen = true;
      turn.length += text.length;
      turn.messageId = messageId;
    },

    breakText(turnId) {
      const turn = turns.get(turnId);
      if (turn !== undefined) turn.partOpen = false;
    },

    end(turnId, end) {
      const turn = turns.get(turnId);
      turns.delete(turnId);
      if (turn === undefined || turn.cut) return null;
      if (end.failed || end.nextPromptWaiting) return null;
      if (end.stopReason !== "end_turn") return null;
      if (!turn.parts.some(hasA2uiBlock)) return null;
      const { preferences, fixAttempt } = turn.announcement;
      const check = checkChatForm(turn.parts, preferences);
      if (check.ok) return null;
      const attempt = fixAttempt + 1;
      return {
        attempt,
        prompt: chatFormFixPrompt(check, attempt, preferences),
      };
    },

    forget(sessionId) {
      for (const [turnId, turn] of turns)
        if (turn.sessionId === sessionId) turns.delete(turnId);
    },

    clear() {
      turns.clear();
    },
  };
}
