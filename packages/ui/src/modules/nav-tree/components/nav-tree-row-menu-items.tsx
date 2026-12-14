import { Download, Edit, Pin, PinFilled, TrashCan } from "@carbon/icons-react";

import { ContextMenuItem } from "@/components/ui/context-menu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

const ITEMS = { dropdown: DropdownMenuItem, context: ContextMenuItem };

export interface NavTreeRowMenuActions {
  pinned: boolean;
  onTogglePin: () => void;
  onRename: () => void;
  onExportTimeline: (() => void) | undefined;
  onDelete: () => void;
}

export function NavTreeRowMenuItems({
  menu,
  pinned,
  onTogglePin,
  onRename,
  onExportTimeline,
  onDelete,
}: NavTreeRowMenuActions & { menu: keyof typeof ITEMS }) {
  const Item = ITEMS[menu];
  return (
    <>
      <Item data-testid="nav-tree-row-pin" onSelect={onTogglePin}>
        {pinned ? <PinFilled size={14} /> : <Pin size={14} />}
        {pinned ? "Unpin" : "Pin"}
      </Item>
      <Item data-testid="nav-tree-row-rename" onSelect={onRename}>
        <Edit size={14} /> Rename
      </Item>
      {onExportTimeline && (
        <Item data-testid="nav-tree-row-export" onSelect={onExportTimeline}>
          <Download size={14} /> Export telemetry
        </Item>
      )}
      <Item data-testid="nav-tree-row-delete" tone="danger" onSelect={onDelete}>
        <TrashCan size={14} /> Delete
      </Item>
    </>
  );
}
