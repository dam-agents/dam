import {
  type AttentionItem,
  SessionMode,
  SessionType,
  type SessionView,
} from "api-server-api";

import { provisionalSessionView } from "../../sessions/api/queries.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Session a tree row's menu acts on. A row
 * with no attention row knows only its Agent and Session id, which is all
 * Rename and Delete read from it.
 */
export function treeRowSession(
  row: { agentId: string; sessionId: string; item: AttentionItem | null },
  ownerSub: string,
): SessionView {
  if (row.item) return provisionalSessionView(row.item, ownerSub);
  return {
    sessionId: row.sessionId,
    agentId: row.agentId,
    type: SessionType.Regular,
    mode: SessionMode.Chat,
    createdAt: new Date(0).toISOString(),
    title: null,
  };
}
