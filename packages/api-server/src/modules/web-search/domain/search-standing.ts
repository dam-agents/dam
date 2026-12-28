import type { WebSearchVerdict } from "api-server-api";

/* UNIT_BOUNDARY_DESCRIPTION: what an agent's web search rule says of its next search: it runs, it is refused, or the owner is asked. For a sub-agent `parentAgentId` names the parent when its rule does not allow the search either, so the owner answers for both. */
export type WebSearchStanding =
  | { readonly kind: "allow" }
  | { readonly kind: "deny"; readonly by: "agent" | "parent" }
  | { readonly kind: "ask"; readonly parentAgentId: string | null };

/* UNIT_BOUNDARY_DESCRIPTION: the stricter of an agent's own rule and its parent's, where no rule asks: a deny of either refuses, and a search runs unasked only when both allow it. An agent with no parent has its own rule alone. */
export function webSearchStanding(
  own: WebSearchVerdict | null,
  parent: { id: string; verdict: WebSearchVerdict | null } | null,
): WebSearchStanding {
  if (own === "deny") return { kind: "deny", by: "agent" };
  if (parent?.verdict === "deny") return { kind: "deny", by: "parent" };
  const parentAllows = parent === null || parent.verdict === "allow";
  if (own === "allow" && parentAllows) return { kind: "allow" };
  return { kind: "ask", parentAgentId: parentAllows ? null : parent.id };
}
