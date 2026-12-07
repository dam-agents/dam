import type { ComponentProps } from "react";

import { FOCUS_RING } from "@/components/ui/focus-ring";
import { cn } from "@/lib/utils";

export function NavTreeLine({
  className,
  ...props
}: Omit<ComponentProps<"button">, "type">) {
  return (
    <button
      type="button"
      className={cn(
        "flex h-7 w-full min-w-0 items-center gap-2 rounded-lg pr-2 pl-[35px] text-left font-mono text-xs text-muted-foreground transition-colors hover:text-foreground",
        FOCUS_RING,
        className,
      )}
      {...props}
    />
  );
}
