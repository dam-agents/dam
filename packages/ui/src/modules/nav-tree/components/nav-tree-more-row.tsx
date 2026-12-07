import type { SessionView } from "api-server-api";

import { cn } from "@/lib/utils";

import { useSenderNames } from "../../sessions/hooks/use-sender-names.js";
import type { TreeRow } from "../lib/group-rows.js";
import { type MoreEntry, sessionKindLabel } from "../lib/more-list.js";
import { NavTreeRow } from "./nav-tree-row.js";

export interface MoreRowActions {
  onOpen: (row: TreeRow) => void;
  onTogglePin: (row: TreeRow) => void;
  onRename: (session: SessionView) => void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: one Session in the "more" list: a tree row with
 * the same mark and ⋯ menu, plus, at its right end, the kind when it is not a
 * chat, and on a Shared Agent the person who started it when that is not the
 * viewer.
 */
export function NavTreeMoreRow({
  entry,
  shared,
  child = false,
  actions,
}: {
  entry: MoreEntry;
  shared: boolean;
  child?: boolean;
  actions: MoreRowActions;
}) {
  const { session, row } = entry;
  const startedBy = useSenderNames(session.agentId).otherName(
    session.startedBy,
  );
  const aside = [sessionKindLabel(session), shared ? startedBy : null].filter(
    Boolean,
  );
  return (
    <NavTreeRow
      row={row}
      onOpen={() => actions.onOpen(row)}
      onTogglePin={() => actions.onTogglePin(row)}
      onRename={actions.onRename}
      className={cn("rounded-none", child ? "pl-10" : "pl-4")}
      aside={
        aside.length > 0 && (
          <span
            data-testid="nav-tree-more-kind"
            className="max-w-[45%] shrink-0 truncate font-mono text-xs text-muted-foreground"
          >
            {aside.join(" · ")}
          </span>
        )
      }
    />
  );
}
