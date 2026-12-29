import { type RefObject, useEffect, useRef } from "react";

const RETRY_DELAY_MS = 10_000;

function scrollBoxOf(element: HTMLElement): HTMLElement | null {
  for (let box = element.parentElement; box; box = box.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(box).overflowY)) return box;
  }
  return null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: loads the next page while the end of a list is in
 * sight in the box that scrolls it. The observer starts again after each load,
 * and whenever `shown` changes, so a page that does not fill the box asks for
 * the next one at once. After a failed load it waits ten seconds before it
 * asks again, and only while the end stays in sight. `onAway` says that the
 * end is out of sight.
 */
export function useLoadOnScrollEnd({
  endRef,
  enabled,
  failed = false,
  shown,
  onEnd,
  onAway,
}: {
  endRef: RefObject<HTMLElement | null>;
  enabled: boolean;
  failed?: boolean;
  shown?: number;
  onEnd: () => void;
  onAway?: () => void;
}): void {
  const callbacks = useRef({ onEnd, onAway });
  useEffect(() => {
    callbacks.current = { onEnd, onAway };
  });
  useEffect(() => {
    const end = endRef.current;
    if (!enabled || !end) return;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver(
      (records) => {
        clearTimeout(retry);
        if (!records[records.length - 1]?.isIntersecting)
          callbacks.current.onAway?.();
        else if (failed)
          retry = setTimeout(() => callbacks.current.onEnd(), RETRY_DELAY_MS);
        else callbacks.current.onEnd();
      },
      { root: scrollBoxOf(end), rootMargin: "0px 0px 120px 0px" },
    );
    observer.observe(end);
    return () => {
      clearTimeout(retry);
      observer.disconnect();
    };
  }, [endRef, enabled, failed, shown]);
}
