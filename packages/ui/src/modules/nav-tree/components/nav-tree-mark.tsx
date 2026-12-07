import { cn } from "@/lib/utils";

import { ROW_MARK_LABELS, type RowMark } from "../lib/row-mark.js";

const BOX = "flex size-3.5 shrink-0 items-center justify-center rounded-full";

export function NavTreeMark({ mark }: { mark: RowMark | null }) {
  if (mark === null) return <span aria-hidden className={BOX} />;
  return (
    <span
      role="img"
      aria-label={ROW_MARK_LABELS[mark]}
      data-testid="nav-tree-mark"
      data-mark={mark}
      className={cn(
        BOX,
        mark === "working" &&
          "border-2 border-foreground/60 border-r-transparent motion-safe:animate-spin",
        mark === "failed" &&
          "border-[1.5px] border-foreground text-[10px] leading-none font-bold text-foreground",
      )}
    >
      {mark === "unread" && (
        <span aria-hidden className="size-2 rounded-full bg-foreground" />
      )}
      {mark === "failed" && <span aria-hidden>!</span>}
    </span>
  );
}
