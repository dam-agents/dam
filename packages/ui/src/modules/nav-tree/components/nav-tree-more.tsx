import type { AttentionTreeCounts, SessionView } from "api-server-api";

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

import type { AgentView } from "../../../types.js";
import type { TreeRow } from "../lib/group-rows.js";
import type { ShownRows } from "../lib/more-list.js";
import { NavTreeMoreLine } from "./nav-tree-more-line.js";
import { NavTreeMoreList } from "./nav-tree-more-list.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the "N more" line and the list it opens beside
 * the sidebar. A click on the line opens or closes the list, and Escape or a
 * click outside closes it, as does opening a Session from it. The list reads
 * the Agent's own session list, so the group that shows it wakes the Agent
 * while it is open.
 */
export function NavTreeMore({
  agent,
  more,
  rows,
  open,
  onOpenChange,
  onOpenRow,
  onTogglePin,
  onRename,
}: {
  agent: AgentView;
  more: AttentionTreeCounts | null;
  rows: ShownRows;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenRow: (row: TreeRow) => void;
  onTogglePin: (row: TreeRow) => void;
  onRename: (session: SessionView) => void;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <NavTreeMoreLine
          more={more}
          className="data-[state=open]:text-foreground"
        />
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={16}
        tail={false}
        aria-label={`More sessions of ${agent.name}`}
        className="w-[380px] max-w-[calc(100vw-32px)] overflow-hidden p-0"
      >
        <NavTreeMoreList
          agent={agent}
          more={more}
          rows={rows}
          actions={{
            onOpen: (row) => {
              onOpenRow(row);
              onOpenChange(false);
            },
            onTogglePin,
            onRename,
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
