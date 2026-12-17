import { Locked } from "@carbon/icons-react";

import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";

import { useOpenSession } from "../../sessions/hooks/use-open-session.js";
import type { WaitingApproval } from "../lib/page-conversation-host.js";

export const CONVERSATION_APPROVAL_LEAD = "The agent waits for your approval.";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the line above a page whose chat reply waits
 * for the owner's approval of a step. The app draws it from the Session it
 * follows, outside the page's frame, so page code can neither show nor hide
 * it, and the page never answers an approval: its action opens the Session,
 * where the owner answers.
 */
export function ConversationApprovalNotice({
  waiting,
}: {
  waiting: WaitingApproval;
}) {
  const openSession = useOpenSession();
  return (
    <Notice
      icon={Locked}
      tone="warning"
      title={CONVERSATION_APPROVAL_LEAD}
      className="m-2 shrink-0"
      action={
        <Button
          size="sm"
          variant="outline"
          onClick={() => openSession(waiting.agentId, waiting.sessionId)}
        >
          Open session
        </Button>
      }
    >
      A reply in this page needs you to allow a step. Answer in the session and
      the reply goes on.
    </Notice>
  );
}
