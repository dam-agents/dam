import { type RefObject, useEffect, useState } from "react";

import { prefersReducedMotion } from "@/components/ui/collapse";

import { alertsOutside } from "../lib/alerts-outside.js";

interface PillCounts {
  above: number;
  below: number;
}

const NONE: PillCounts = { above: 0, below: 0 };

function bringIntoView(el: HTMLElement | undefined) {
  el?.scrollIntoView({
    block: "center",
    behavior: prefersReducedMotion() ? "auto" : "smooth",
  });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: how many marked parts of the tree sit above and
 * below what the scroll box shows, counted again on scroll, on resize and on
 * every change of the tree's rows. Each side's action scrolls the nearest one
 * into view.
 */
export function useAlertPills(boxRef: RefObject<HTMLElement | null>) {
  const [counts, setCounts] = useState<PillCounts>(NONE);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const { above, below } = alertsOutside(box);
      setCounts((prev) =>
        prev.above === above.length && prev.below === below.length
          ? prev
          : { above: above.length, below: below.length },
      );
    };
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };
    schedule();
    box.addEventListener("scroll", schedule, { passive: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(box);
    const changes = new MutationObserver(schedule);
    changes.observe(box, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-nav-tree-alert"],
    });
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      box.removeEventListener("scroll", schedule);
      resize.disconnect();
      changes.disconnect();
    };
  }, [boxRef]);

  const box = () => boxRef.current;
  return {
    above: counts.above,
    below: counts.below,
    showAbove: () => {
      const el = box();
      if (!el) return;
      const { above } = alertsOutside(el);
      bringIntoView(above[above.length - 1]);
    },
    showBelow: () => {
      const el = box();
      if (el) bringIntoView(alertsOutside(el).below[0]);
    },
  };
}
