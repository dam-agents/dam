import type { WebSearchVerdict } from "api-server-api";

/* UNIT_BOUNDARY_DESCRIPTION: the stricter of two web search rules, where no rule asks: a deny of either denies, and a search runs unasked only when both allow it. */
export function stricterWebSearchVerdict(
  own: WebSearchVerdict | null,
  parent: WebSearchVerdict | null,
): WebSearchVerdict | null {
  if (own === "deny" || parent === "deny") return "deny";
  return own === "allow" && parent === "allow" ? "allow" : null;
}
