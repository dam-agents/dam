import { useEffect, useState } from "react";

/**
 * UNIT_BOUNDARY_DESCRIPTION: A state that is only worth showing when it lasts:
 * it shows once it has held for `delayMs`, so a short one never flashes, and
 * once shown it stays for at least `minMs`, so it never flickers. Past that
 * minimum it goes in the same render as the state ends.
 */
export function useShownAfter(
  on: boolean,
  { delayMs, minMs }: { delayMs: number; minMs: number },
): boolean {
  const [shown, setShown] = useState(false);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => {
      setShown(true);
      setHeld(true);
    }, delayMs);
    return () => clearTimeout(timer);
  }, [on, delayMs]);
  useEffect(() => {
    if (!held) return;
    const timer = setTimeout(() => setHeld(false), minMs);
    return () => clearTimeout(timer);
  }, [held, minMs]);
  useEffect(() => {
    if (on || held || !shown) return;
    const timer = setTimeout(() => setShown(false), 0);
    return () => clearTimeout(timer);
  }, [on, held, shown]);
  return shown && (on || held);
}
