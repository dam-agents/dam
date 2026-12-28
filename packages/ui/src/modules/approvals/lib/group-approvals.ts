import type { ApprovalView } from "api-server-api";

export function approvalGroupKey(approval: ApprovalView): string {
  const p = approval.payload;
  if (p.kind === "web_search")
    return JSON.stringify([
      approval.agentId,
      approval.status,
      p.key,
      p.parentAgentId ?? null,
    ]);
  if (p.kind === "mcp_tool_call" || p.kind === "slack_post")
    return JSON.stringify([approval.agentId, approval.status, p.key]);
  if (p.kind !== "ext_authz") return approval.id;
  /* UNIT_BOUNDARY_DESCRIPTION: a request that waits with its content is answered by reading all of it, so it never shares a card: two requests to one address may differ in a header or in the body, and one answer would cover content nobody read. */
  if (p.contentKey !== undefined) return approval.id;
  return JSON.stringify([
    approval.agentId,
    approval.status,
    p.host.toLowerCase(),
    p.port ?? null,
    p.method,
    p.path,
    p.parentAgentId ?? null,
  ]);
}

export function groupBy<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()];
}
