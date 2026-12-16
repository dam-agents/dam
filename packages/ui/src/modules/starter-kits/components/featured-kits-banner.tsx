import type { StarterKitView } from "api-server-api";
import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { usePrefersReducedMotion } from "@/hooks/use-prefers-reduced-motion";
import { cn } from "@/lib/utils";

const SHAPES = [
  "/starter-kits/featured-shapes-1.svg",
  "/starter-kits/featured-shapes-2.svg",
  "/starter-kits/featured-shapes-3.svg",
] as const;

const ROTATE_MS = 7000;

const FADE =
  "transition-opacity duration-1000 ease-in-out motion-reduce:transition-none";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The banner above the starter kit tabs that shows
 * the kits the install features, one at a time, so a new user has a place to
 * start. It moves on to the next kit every few seconds, the text and the art
 * fading together, and holds still while a mouse is over it or the keyboard
 * focus is in it, and for a user who asks for reduced motion. A dot shows
 * another kit. The art is drawn for a 1000px banner: on a narrower one it
 * keeps clear of the text and the banner clips its right side.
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
  const shownIndex = Math.min(index, kits.length - 1);
  const shown = kits[shownIndex];
  const sectionRef = useRef<HTMLElement>(null);
  const [hovered, setHovered] = useState(false);
  const [wait, setWait] = useState(0);
  const reducedMotion = usePrefersReducedMotion();
  const rotates = kits.length > 1 && !hovered && !reducedMotion;

  useEffect(() => {
    if (!rotates) return;
    const timer = setTimeout(() => {
      if (sectionRef.current?.querySelector(":focus-visible")) {
        setWait((n) => n + 1);
      } else {
        setIndex((shownIndex + 1) % kits.length);
      }
    }, ROTATE_MS);
    return () => clearTimeout(timer);
  }, [rotates, shownIndex, kits.length, wait]);

  if (!shown) return null;

  return (
    <section
      ref={sectionRef}
      aria-labelledby={labelId}
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") setHovered(true);
      }}
      onPointerLeave={() => setHovered(false)}
      className="@container relative mb-6 flex min-h-[280px] flex-col overflow-hidden rounded-lg bg-featured-surface px-6 pb-[17px] pt-[38px] md:pl-[46px]"
    >
      <div className="relative z-content flex flex-col items-start gap-[14px]">
        <p
          id={labelId}
          className="font-mono text-2xs uppercase leading-normal tracking-[1.1px] text-muted-foreground"
        >
          Featured kits
        </p>
        <div className="grid">
          {kits.map((kit, i) => (
            <div
              key={`${kit.catalog}/${kit.id}`}
              aria-hidden={i !== shownIndex}
              inert={i !== shownIndex}
              className={cn(
                "flex flex-col items-start gap-[14px] [grid-area:1/1]",
                FADE,
                i === shownIndex ? "opacity-100" : "opacity-0",
              )}
            >
              <h3 className="max-w-[420px] text-[40px] font-light leading-[1.05] tracking-[-1.2px] text-foreground">
                {kit.name}
              </h3>
              <p className="line-clamp-2 max-w-[420px] text-base leading-normal text-muted-foreground">
                {kit.tagline ?? kit.description}
              </p>
            </div>
          ))}
        </div>
        <Button className="h-9 font-normal" onClick={() => onOpen(shown)}>
          See details
        </Button>
      </div>
      {kits.length > 1 && (
        <div className="relative z-content -ml-[9px] mt-auto flex pt-3">
          {kits.map((kit, i) => (
            <button
              key={`${kit.catalog}/${kit.id}`}
              type="button"
              aria-label={`Show ${kit.name}`}
              aria-current={kit === shown ? "true" : undefined}
              onClick={() => setIndex(i)}
              className="flex h-6 items-center px-[9px]"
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
      {SHAPES.map((src, i) => (
        <img
          key={src}
          src={src}
          alt=""
          aria-hidden="true"
          width={500}
          height={280}
          className={cn(
            "pointer-events-none absolute left-[max(500px,calc(100%_-_500px))] top-0 hidden h-[280px] w-[500px] max-w-none @min-[42rem]:block",
            FADE,
            i === shownIndex % SHAPES.length ? "opacity-100" : "opacity-0",
          )}
        />
      ))}
    </section>
  );
}
