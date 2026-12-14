import { type RefObject, useEffect, useRef } from "react";

/**
 * UNIT_BOUNDARY_DESCRIPTION: loads the next page while the end of a scroll
 * box is in sight. The observer starts again after each load, so a page that
 * does not fill the box asks for the next one at once.
 */
export function useLoadOnScrollEnd({
  rootRef,
  endRef,
  enabled,
  onEnd,
}: {
  rootRef: RefObject<HTMLElement | null>;
  endRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  onEnd: () => void;
}): void {
  const onEndRef = useRef(onEnd);
  useEffect(() => {
    onEndRef.current = onEnd;
  });
  useEffect(() => {
    const root = rootRef.current;
    const end = endRef.current;
    if (!enabled || !root || !end) return;
    const observer = new IntersectionObserver(
      (records) => {
        if (records.some((record) => record.isIntersecting)) onEndRef.current();
      },
      { root, rootMargin: "0px 0px 120px 0px" },
    );
    observer.observe(end);
    return () => observer.disconnect();
  }, [rootRef, endRef, enabled]);
}
