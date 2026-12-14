import type { ComponentProps } from "react";

import { FOCUS_RING } from "@/components/ui/focus-ring";
import { cn } from "@/lib/utils";

import { AVATAR_COLUMN, FOLD_COLUMN, TREE_LINE } from "./nav-tree-columns.js";

export function NavTreeLine({
  className,
  children,
  ...props
}: Omit<ComponentProps<"button">, "type">) {
  return (
    <button
      type="button"
      className={cn(
        TREE_LINE,
        "h-7 w-full min-w-0 text-left font-mono text-xs text-muted-foreground transition-colors hover:text-foreground",
        FOCUS_RING,
        className,
      )}
      {...props}
    >
      <span aria-hidden className={FOLD_COLUMN} />
      <span aria-hidden className={AVATAR_COLUMN} />
      {children}
    </button>
  );
}
