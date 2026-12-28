import { allowedForParentNote, type ApprovalView } from "api-server-api";

import { cn } from "@/lib/utils";

import { useAgent } from "../../agents/api/queries.js";

/* UNIT_BOUNDARY_DESCRIPTION: the line on a sub-agent's request that its parent is not allowed either: an allow is then for both, and it names the parent. */
export function AllowedForParentNote({
  approval,
  className,
}: {
  approval: ApprovalView;
  className?: string;
}) {
  const { payload } = approval;
  const parentId =
    "parentAgentId" in payload ? (payload.parentAgentId ?? null) : null;
  const parent = useAgent(parentId);
  if (parentId === null) return null;
  return (
    <p
      data-testid="approval-for-parent"
      className={cn("text-sm text-muted-foreground break-words", className)}
    >
      {allowedForParentNote(parent?.name)}
    </p>
  );
}
