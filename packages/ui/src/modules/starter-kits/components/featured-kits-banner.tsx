import type { StarterKitView } from "api-server-api";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The banner above the starter kit tabs that shows
 * the kits the install features, one at a time, so a new user has a place to
 * start. A dot shows another kit; the banner never moves on by itself.
 */
export function FeaturedKitsBanner({
  kits,
  onOpen,
}: {
  kits: readonly StarterKitView[];
  onOpen: (kit: StarterKitView) => void;
}) {
  const [index, setIndex] = useState(0);
  const labelId = useId();
  const shown = kits[Math.min(index, kits.length - 1)];
  if (!shown) return null;

  return (
    <section
      aria-labelledby={labelId}
      className="@container relative mb-6 flex min-h-[280px] flex-col overflow-hidden rounded-lg border border-featured-line bg-featured-surface px-6 pb-[17px] pt-[38px] md:pl-[46px]"
    >
      <div className="relative z-10 flex flex-col items-start gap-[14px]">
        <p
          id={labelId}
          className="font-mono text-[11px] uppercase leading-normal tracking-[1.1px] text-muted-foreground"
        >
          Featured kits
        </p>
        <h3 className="max-w-[420px] text-[40px] font-light leading-[1.05] tracking-[-1.2px] text-foreground">
          {shown.name}
        </h3>
        <p className="line-clamp-2 max-w-[420px] text-base leading-normal text-muted-foreground">
          {shown.tagline ?? shown.description}
        </p>
        <Button className="h-9 font-normal" onClick={() => onOpen(shown)}>
          See details
        </Button>
      </div>
      {kits.length > 1 && (
        <div className="relative z-10 -ml-[3px] mt-auto flex pt-3">
          {kits.map((kit, i) => (
            <button
              key={`${kit.catalog}/${kit.id}`}
              type="button"
              aria-label={`Show ${kit.name}`}
              aria-current={kit === shown ? "true" : undefined}
              onClick={() => setIndex(i)}
              className="flex h-6 min-w-6 items-center justify-center"
            >
              <span
                className={cn(
                  "h-1.5 rounded-[3px]",
                  kit === shown
                    ? "w-[18px] bg-foreground"
                    : "w-1.5 bg-foreground/25",
                )}
              />
            </button>
          ))}
        </div>
      )}
      <img
        src="/starter-kits/featured-shapes.svg"
        alt=""
        aria-hidden="true"
        width={239}
        height={174.51}
        className="pointer-events-none absolute bottom-0 right-6 hidden @min-[42rem]:block"
      />
    </section>
  );
}
