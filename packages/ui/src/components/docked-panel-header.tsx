import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export function DockedPanelHeader({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex h-12 shrink-0 items-center gap-2 border-b border-border px-4",
        className,
      )}
    >
      {children}
    </div>
  );
}
