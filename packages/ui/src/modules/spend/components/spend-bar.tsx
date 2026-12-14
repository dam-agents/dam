import { cn } from "@/lib/utils";

export function SpendBarTrack({
  pct,
  label,
  color,
  fillClassName,
  className,
  trackClassName = "h-5 rounded bg-muted",
  extraPct = 0,
  extraFillClassName,
}: {
  pct: number;
  label: string;
  color?: string;
  fillClassName?: string;
  className?: string;
  trackClassName?: string;
  extraPct?: number;
  extraFillClassName?: string;
}) {
  const hasExtra = extraPct > 0;
  return (
    <div
      className={cn("flex overflow-hidden", trackClassName, className)}
      role="img"
      aria-label={label}
    >
      <div
        className={cn(
          "h-full shrink-0 rounded",
          fillClassName,
          hasExtra && "rounded-r-none",
        )}
        style={{
          width: pct > 0 ? `max(${pct}%, 8px)` : "0px",
          background: color,
        }}
      />
      {hasExtra && (
        <div
          className={cn(
            "h-full shrink-0 rounded",
            extraFillClassName,
            pct > 0 && "rounded-l-none",
          )}
          style={{ width: `${extraPct}%` }}
        />
      )}
    </div>
  );
}
