import { WarningAlt } from "@carbon/icons-react";
import type { LibraryArtifact } from "api-server-api";

import { Notice } from "@/components/ui/notice";

import { findAgent, useAgents } from "../../agents/api/queries.js";
import {
  BLOCKED_NOTICE_LEAD,
  blockedNoticeAction,
} from "../lib/blocked-notice.js";

export function BlockedNotice({ artifact }: { artifact: LibraryArtifact }) {
  const { data: agents } = useAgents();
  const publishedByAgent =
    artifact.agentId !== null &&
    (agents === undefined || findAgent(agents, artifact.agentId) !== null);
  return (
    <Notice
      icon={WarningAlt}
      tone="warning"
      title={BLOCKED_NOTICE_LEAD}
      className="m-2 shrink-0"
    >
      {blockedNoticeAction(publishedByAgent)}
    </Notice>
  );
}
