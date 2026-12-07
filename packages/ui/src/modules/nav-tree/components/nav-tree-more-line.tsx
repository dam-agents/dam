import { ChevronRight } from "@carbon/icons-react";
import type { AttentionTreeCounts } from "api-server-api";
import type { ComponentProps } from "react";

import { WorkingDots } from "../../sessions/components/working-dots.js";
import { ACTION_COLUMN } from "./nav-tree-columns.js";
import { NavTreeLine } from "./nav-tree-line.js";

const label = (more: AttentionTreeCounts | null) =>
  more ? [`${more.total} more`, ...extras(more)].join(" · ") : "More";

const extras = (more: AttentionTreeCounts) =>
  [
    more.unread > 0 && `${more.unread} unread`,
    more.failed > 0 && `${more.failed} failed`,
  ].filter(Boolean);

/**
 * UNIT_BOUNDARY_DESCRIPTION: the "N more" line under an Agent's recent rows:
 * how many of its Sessions the group does not show, how many of those are
 * unread or failed, and dots while any of them works. It shows also at
 * "0 more", since it is the way to the rest of the Agent's Sessions. A change
 * of count changes only the text, so no row moves. A Shared Agent's line has
 * no counts, since an Agent Editor has no unread state, and says only "More".
 */
export function NavTreeMoreLine({
  more,
  ...props
}: {
  more: AttentionTreeCounts | null;
} & ComponentProps<typeof NavTreeLine>) {
  return (
    <NavTreeLine data-testid="nav-tree-more" {...props}>
      <span className="min-w-0 truncate">{label(more)}</span>
      {more && more.working > 0 && (
        <WorkingDots title={`${more.working} working`} className="shrink-0" />
      )}
      <span className="flex-1" />
      <span aria-hidden className={ACTION_COLUMN}>
        <ChevronRight size={12} />
      </span>
    </NavTreeLine>
  );
}
