import { Notification } from "@carbon/icons-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

import { isMobile } from "../../../lib/breakpoints.js";
import { useStore } from "../../../store.js";
import { useAttention } from "../../home/api/queries.js";
import { useDefaultModelNotices } from "../../home/hooks/use-default-model-notices.js";
import { useOutageAlerts } from "../../home/hooks/use-outage-alerts.js";
import { useOwnerQuestionNotices } from "../../home/hooks/use-owner-question-notices.js";
import { useSecurityCheckNotices } from "../../home/hooks/use-security-check-notices.js";
import { useWaitingApprovals } from "../../home/hooks/use-waiting-approvals.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The single bell button shown in the chat top
 * strip, the phone header, and the corner of every non-chat page.
 * It reads the waiting count across approvals and notices and opens or toggles
 * the Notifications drawer.
 */
export function ApprovalsBellButton({
  showActive = false,
}: {
  showActive?: boolean;
}) {
  const approvalsOpen = useStore((s) => s.approvalsOpen);
  const setApprovalsOpen = useStore((s) => s.setApprovalsOpen);
  const setMobileScreen = useStore((s) => s.setMobileScreen);
  const attention = useAttention().data;
  const waiting =
    useWaitingApprovals().length +
    useDefaultModelNotices().waiting.length +
    useOutageAlerts().waiting.length +
    useOwnerQuestionNotices().waiting.length +
    useSecurityCheckNotices().waiting.length +
    ((attention?.costReviews.length ?? 0) > 0 ? 1 : 0);
  const label =
    waiting === 0
      ? "Notifications"
      : `Notifications, ${String(waiting)} ${waiting === 1 ? "needs" : "need"} you`;
  const pressed = showActive && approvalsOpen;

  return (
    <Tooltip content={label} side="bottom">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={label}
        aria-pressed={pressed}
        data-testid="side-panel-tab-approvals"
        className={cn(
          "relative h-8 w-8 rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground [&_svg]:size-4",
          pressed && "bg-muted text-foreground",
        )}
        onClick={() => {
          if (showActive) {
            setApprovalsOpen(!approvalsOpen);
            return;
          }
          setApprovalsOpen(true);
          if (isMobile()) setMobileScreen("files");
        }}
      >
        <Notification size={16} />
        {waiting > 0 && (
          <Badge
            data-testid="side-panel-badge-approvals"
            className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full border-0 px-1 text-[10px] font-bold text-white bg-warning hover:bg-warning"
          >
            {waiting > 9 ? "9+" : waiting}
          </Badge>
        )}
      </Button>
    </Tooltip>
  );
}
