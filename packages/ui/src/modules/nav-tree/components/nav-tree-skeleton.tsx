import { cn } from "@/lib/utils";

import {
  ACTION_COLUMN,
  AVATAR_COLUMN,
  FOLD_COLUMN,
  TREE_LINE,
} from "./nav-tree-columns.js";

const BAR = "inline-block h-[0.7em] rounded bg-muted align-middle";
const PLACEHOLDER_GROUPS = 3;

function SkeletonRow() {
  return (
    <div className={cn(TREE_LINE, "h-8")}>
      <span className={FOLD_COLUMN} />
      <span className={AVATAR_COLUMN}>
        <span className="size-3.5 rounded-full bg-muted" />
      </span>
      <span className="min-w-0 flex-1 text-sm">
        <span className={cn(BAR, "w-3/5")} />
      </span>
      <span className={ACTION_COLUMN} />
    </div>
  );
}

function SkeletonMoreLine() {
  return (
    <div className={cn(TREE_LINE, "h-7")}>
      <span className={FOLD_COLUMN} />
      <span className={AVATAR_COLUMN} />
      <span className="min-w-0 flex-1 text-xs">
        <span className={cn(BAR, "w-1/4 bg-muted/60")} />
      </span>
    </div>
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the place a group's rows take while the tree
 * reads them: one row and the "N more" line, in the tree's columns, so the
 * group keeps about the height it will have and the rows below move little.
 */
export function NavTreeRowsSkeleton() {
  return (
    <div
      aria-hidden
      data-testid="nav-tree-rows-loading"
      className="animate-pulse"
    >
      <SkeletonRow />
      <SkeletonMoreLine />
    </div>
  );
}

export function NavTreeGroupsSkeleton() {
  return (
    <div aria-hidden data-testid="nav-tree-loading" className="animate-pulse">
      {Array.from({ length: PLACEHOLDER_GROUPS }, (_, index) => (
        <div
          key={index}
          className="border-t border-border pb-1 first:border-t-0"
        >
          <div className={cn(TREE_LINE, "py-1.5")}>
            <span className={FOLD_COLUMN} />
            <span className={AVATAR_COLUMN}>
              <span className="size-6 rounded-full bg-muted" />
            </span>
            <span className="min-w-0 flex-1 text-sm">
              <span className={cn(BAR, "w-2/5")} />
            </span>
          </div>
          <SkeletonRow />
          <SkeletonMoreLine />
        </div>
      ))}
    </div>
  );
}
