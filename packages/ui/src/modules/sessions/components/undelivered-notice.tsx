import { Warning } from "@carbon/icons-react";

import type { Attachment, Message } from "../../../types.js";
import { describeSendError, isSpendRefusal } from "../../acp/errors.js";
import type { SendPromptOptions } from "../hooks/use-acp-prompt.js";
import { useSpendRefusalViewer } from "../hooks/use-spend-refusal-viewer.js";
import { UndeliveredActionsMenu } from "./undelivered-actions-menu.js";

export type OnRetry = (
  text: string,
  attachments?: Attachment[],
  opts?: Pick<SendPromptOptions, "retryOf" | "blocks" | "firstSentAt">,
) => void;

/**
 * UNIT_BOUNDARY_DESCRIPTION: the only place retry arguments are assembled, so
 * a resend carries the whole original message — text, and the content blocks
 * a recovered prompt was stored with — from every surface that offers it.
 * retryOf names the undelivered user prompt the resend supersedes, so only a
 * user-role bubble passes its id: an interrupted turn's bubble is the agent's
 * partial reply, and naming it would delete that reply on retry. A reply that
 * failed keeps the prompt it answered, so its error can offer a resend too.
 */
export function retryHandlerFor(
  message: Message,
  onRetry: OnRetry,
): (() => void) | undefined {
  const retryWith = message.error?.retryWith ?? message.retryWith;
  if (!retryWith) return undefined;
  return () => {
    onRetry(retryWith.text, retryWith.attachments, {
      ...(message.role === "user"
        ? { retryOf: message.id, firstSentAt: retryWith.firstSentAt }
        : {}),
      ...(retryWith.blocks ? { blocks: retryWith.blocks } : {}),
    });
  };
}

export function UndeliveredNotice({
  message,
  onRetry,
  onDelete,
}: {
  message: Message;
  onRetry: OnRetry;
  onDelete: (id: string) => void;
}) {
  const raw = message.error?.message ?? "";
  const viewer = useSpendRefusalViewer(isSpendRefusal(raw));
  const described = describeSendError(raw, viewer);
  return (
    <div
      data-testid="undelivered-marker"
      role="alert"
      className="-mx-4 mt-1 flex items-start gap-2 border-t border-danger/40 px-4 pt-2"
    >
      <Warning size={16} className="text-danger shrink-0 mt-0.5" />
      <div className="flex-1 min-w-0 flex flex-col gap-1">
        <span className="text-xs text-foreground break-words">
          {described.title && (
            <span className="font-bold text-danger">{described.title} </span>
          )}
          {described.message}
        </span>
        {described.hint && (
          <span className="text-xs text-muted-foreground break-words">
            {described.hint}
          </span>
        )}
      </div>
      <UndeliveredActionsMenu
        message={message}
        onRetry={retryHandlerFor(message, onRetry)}
        onDelete={onDelete}
      />
    </div>
  );
}
