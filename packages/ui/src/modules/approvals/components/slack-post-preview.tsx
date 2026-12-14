import type { SlackPostPayload } from "api-server-api";

import { SlackMarkup } from "./slack-markup.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the message of a post an agent wants to make into a Slack conversation it is not connected to, as Slack will show it, under the name of the conversation it goes to. The text is gone once the approval is answered or ends, so the card then shows only where the post was meant to go.
 */
export function SlackPostPreview({
  payload,
  sender,
}: {
  payload: SlackPostPayload;
  sender: string;
}) {
  const target = payload.targetLabel ?? payload.conversationId;
  return (
    <div
      data-testid="slack-post-preview"
      className="rounded-lg border border-border bg-background px-3.5 py-3"
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="text-sm font-bold text-foreground">{sender}</span>
        <span className="text-xs text-muted-foreground">
          {payload.text === undefined
            ? `a post for ${target}`
            : `how it will look in ${target}`}
        </span>
      </div>
      {payload.text !== undefined && (
        <div className="mt-0.5 max-h-80 overflow-y-auto text-sm leading-relaxed text-foreground">
          <SlackMarkup text={payload.text} />
        </div>
      )}
    </div>
  );
}
