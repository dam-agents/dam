import { cn } from "@/lib/utils";

import { FOLD_COLUMN, TREE_LINE } from "./nav-tree-columns.js";

export function NavTreeDivider() {
  return (
    <div
      aria-hidden
      data-testid="nav-tree-divider"
      className={cn(TREE_LINE, "my-1.5")}
    >
      <span className={FOLD_COLUMN} />
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}
