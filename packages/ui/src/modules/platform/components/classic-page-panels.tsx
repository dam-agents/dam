import { useCallback } from "react";

import { useStore } from "../../../store.js";
import { ApprovalsDrawer } from "../../home/components/approvals-panel.js";
import { ApprovalsBellButton } from "../../sessions/components/approvals-bell-button.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The right edge of a page: the approvals bell in
 * the page's own top corner, and Approvals as a drawer over the page, so no
 * icon column takes room beside the page. The drawer reads `approvalsOpen`, so
 * a phone's top bar opens it the same way.
 */
export function ClassicPageActions() {
  return (
    <div className="pointer-events-none sticky top-0 z-raised hidden justify-end px-4 pt-3 md:flex md:px-6">
      <div className="pointer-events-auto flex items-center gap-1">
        <ApprovalsBellButton />
      </div>
    </div>
  );
}

export function ClassicPagePanels() {
  const approvalsOpen = useStore((s) => s.approvalsOpen);
  const setApprovalsOpen = useStore((s) => s.setApprovalsOpen);
  const close = useCallback(() => setApprovalsOpen(false), [setApprovalsOpen]);
  if (approvalsOpen) return <ApprovalsDrawer onClose={close} />;
  return null;
}
