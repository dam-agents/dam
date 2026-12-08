import type { ReactNode } from "react";
import { match } from "ts-pattern";

import { cn } from "@/lib/utils";

import { ROW_MARK_LABELS, type RowMark } from "../lib/row-mark.js";

const BOX = "flex size-3.5 shrink-0 items-center justify-center rounded-full";

const look = (mark: RowMark): { className: string; glyph: ReactNode } =>
  match(mark)
    .with("failed", () => ({
      className:
        "border-[1.5px] border-foreground text-[10px] leading-none font-bold text-foreground",
      glyph: <span aria-hidden>!</span>,
    }))
    .with("working", () => ({
      className:
        "border-2 border-foreground/60 border-r-transparent motion-safe:animate-spin",
      glyph: null,
    }))
    .with("unread", () => ({
      className: "",
      glyph: <span aria-hidden className="size-2 rounded-full bg-foreground" />,
    }))
    .exhaustive();

export function NavTreeMark({ mark }: { mark: RowMark | null }) {
  if (mark === null) return <span aria-hidden className={BOX} />;
  const { className, glyph } = look(mark);
  return (
    <span
      role="img"
      aria-label={ROW_MARK_LABELS[mark]}
      data-testid="nav-tree-mark"
      data-mark={mark}
      className={cn(BOX, className)}
    >
      {glyph}
    </span>
  );
}
