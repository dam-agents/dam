import type { ApprovalView } from "api-server-api";

import {
  approvalDetail,
  flaggedDetailSegments,
} from "../../home/lib/approval-copy.js";

export function ApprovalDetailText({
  approval,
  connectionName,
}: {
  approval: ApprovalView;
  connectionName?: (id: string) => string | undefined;
}) {
  const segments = flaggedDetailSegments(approval);
  if (!segments) return <>{approvalDetail(approval, connectionName)}</>;
  return (
    <>
      {segments.map((segment, index) =>
        segment.flagged ? (
          <mark
            key={index}
            data-testid="approval-flagged-text"
            className="rounded-sm bg-warning/25 px-0.5 text-foreground"
          >
            {segment.text}
          </mark>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}
