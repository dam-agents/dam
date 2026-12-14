import type { AttentionTreeAgent, SessionPin } from "api-server-api";
import { useMemo } from "react";

import { getUser } from "../../../auth.js";
import { useStore } from "../../../store.js";
import { useIsAgentOperable } from "../../agents/api/queries.js";
import {
  attentionItemOfSession,
  useAgentSession,
  useProvisionalSessions,
} from "../../sessions/api/queries.js";
import { shownSessionId } from "../../sessions/lib/shown-session.js";
import type { OpenSessionRow } from "../lib/group-rows.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the open Session, when it needs its own row in
 * the tree because it is neither pinned nor recent. Its row reads the Agent's
 * own copy of the Session while the Agent is awake, and the attention record
 * otherwise, so the tree never wakes the Agent for it. The record's row also
 * tells whether the "N more" line counted the Session.
 */
export function useOpenSessionRow(
  tree: readonly AttentionTreeAgent[] | undefined,
  pins: readonly SessionPin[],
): {
  agentId: string | null;
  sessionId: string | null;
  row: OpenSessionRow | null;
} {
  const agentId = useStore((s) => (s.view === "chat" ? s.selectedAgent : null));
  const sessionId = useStore((s) =>
    s.view === "chat" ? shownSessionId(s) : null,
  );
  const group = tree?.find((entry) => entry.agentId === agentId);
  const needed =
    !!agentId &&
    !!sessionId &&
    !!group &&
    !group.recent.some((item) => item.sessionId === sessionId) &&
    !pins.some((pin) => pin.agentId === agentId && pin.sessionId === sessionId);

  const operable = useIsAgentOperable(agentId);
  const { data: live } = useAgentSession(agentId, needed ? sessionId : null, {
    enabled: operable,
  });
  const recordedSessions = useProvisionalSessions(agentId, needed);
  const ownerSub = getUser()?.profile.sub ?? "";

  const row = useMemo((): OpenSessionRow | null => {
    if (!needed || !agentId || !sessionId) return null;
    const recordedView = recordedSessions?.find(
      (s) => s.sessionId === sessionId,
    );
    const recorded = recordedView
      ? attentionItemOfSession(recordedView, ownerSub)
      : null;
    const item = live ? attentionItemOfSession(live, ownerSub) : recorded;
    return { agentId, sessionId, item, recorded };
  }, [needed, agentId, sessionId, recordedSessions, live, ownerSub]);

  return { agentId, sessionId, row };
}
