import { type ReactNode, useRef } from "react";

import { FOCUS_RING } from "@/components/ui/focus-ring";
import { cn } from "@/lib/utils";

import { useAlertPills } from "../hooks/use-alert-pills.js";

const PILL =
  "absolute left-1/2 z-nav -translate-x-1/2 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium whitespace-nowrap text-foreground shadow-sm hover:border-muted-foreground";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the sidebar's scroll box while the tree shows.
 * When a row that counts as unread or failed by the folded group's rule, or a
 * folded Agent with an unread or failed Session, is scrolled out of sight, a
 * pill at that edge says how many, and a click on it brings the nearest one
 * back. A Shared Agent's rows never count.
 */
export function NavTreeScrollBox({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const pills = useAlertPills(boxRef);
  return (
    <div className="relative -mx-2 mt-3 flex min-h-0 flex-1 flex-col">
      <div ref={boxRef} className={className} data-testid="sidebar-sections">
        {children}
      </div>
      {pills.above > 0 && (
        <button
          type="button"
          onClick={pills.showAbove}
          data-testid="nav-tree-pill-above"
          className={cn(PILL, "top-1.5", FOCUS_RING)}
        >
          ↑ {pills.above} unread
        </button>
      )}
      {pills.below > 0 && (
        <button
          type="button"
          onClick={pills.showBelow}
          data-testid="nav-tree-pill-below"
          className={cn(PILL, "bottom-2.5", FOCUS_RING)}
        >
          ↓ {pills.below} unread
        </button>
      )}
    </div>
  );
}
