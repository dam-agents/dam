import type { LibraryArtifact } from "api-server-api";
import { useCallback, useState } from "react";

import { useIsAgentOperable } from "../../agents/api/queries.js";
import { artifactConversationRefusal } from "../lib/artifact-bridge.js";
import type { WaitingApproval } from "../lib/page-conversation-host.js";
import type { ArtifactConversations } from "./use-artifact-conversations.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: what the artifact panel gives the frame it shows
 * for the page's conversations, and what it hears back. An interactive HTML
 * page always gets the conversations' host, with the reason the app refuses
 * at once when it does and whether the shown document was rendered sealed;
 * the Session whose reply waits for the owner's
 * approval is kept for the frame that reported it, so a frame of another
 * version or a snapshot never shows the notice of the one before.
 */
export function useFrameConversations(
  artifact: LibraryArtifact | undefined,
  version: number | undefined,
  agentGone: boolean,
  frameKey: string,
  sealed: boolean,
) {
  const operable = useIsAgentOperable(artifact?.agentId ?? null);
  const [reported, setReported] = useState<{
    frame: string;
    waiting: readonly WaitingApproval[];
  } | null>(null);
  const onApprovalWaiting = useCallback(
    (waiting: readonly WaitingApproval[]) =>
      setReported({ frame: frameKey, waiting }),
    [frameKey],
  );
  const conversations: ArtifactConversations | undefined =
    artifact?.interactive && artifact.kind === "html"
      ? {
          artifactId: artifact.id,
          agentId: artifact.agentId,
          version,
          refusal: artifactConversationRefusal(artifact, version, agentGone),
          sealed,
          operable,
        }
      : undefined;
  const waiting =
    reported?.frame === frameKey ? reported.waiting[0] : undefined;
  return { conversations, onApprovalWaiting, waiting };
}
