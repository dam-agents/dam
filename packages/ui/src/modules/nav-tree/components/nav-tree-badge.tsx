import { cn } from "@/lib/utils";

import type { GroupBadge } from "../lib/group-alerts.js";

export function NavTreeBadge({
  badge,
  className,
}: {
  badge: GroupBadge;
  className?: string;
}) {
  if (badge.kind === "working") {
    return (
      <span
        role="img"
        aria-label="Working"
        data-testid="nav-tree-badge"
        data-badge="working"
        className={cn(
          "absolute -top-1 -right-1.5 size-3 rounded-full border-2 border-muted-foreground border-r-transparent bg-card motion-safe:animate-spin",
          className,
        )}
      />
    );
  }
  return (
    <span
      role="img"
      aria-label={`${badge.count} unread or failed`}
      data-testid="nav-tree-badge"
      data-badge="count"
      className={cn(
        "absolute -top-1.5 -right-2 flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-foreground px-1 font-mono text-[10.5px] leading-none font-semibold text-background ring-2 ring-card",
        className,
      )}
    >
      {badge.count}
    </span>
  );
}
