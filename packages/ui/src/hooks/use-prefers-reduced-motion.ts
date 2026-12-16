import { useMediaQuery } from "./use-is-desktop.js";

export function usePrefersReducedMotion(): boolean {
  return useMediaQuery("(prefers-reduced-motion: reduce)");
}
