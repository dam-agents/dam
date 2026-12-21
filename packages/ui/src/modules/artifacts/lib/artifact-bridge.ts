import type { LibraryArtifact } from "api-server-api";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the latest version of an interactive HTML page
 * an Agent published, public ones included, may call its publishing Agent's API from
 * wherever it is shown: a chat's side panel, the Artifacts library or its own
 * browser tab. It needs no chat, as the server checks the artifact again on
 * every call.
 */
export function canUseArtifactAgentApi(
  artifact: LibraryArtifact | null | undefined,
  version: number | undefined,
): boolean {
  return (
    artifact?.interactive === true &&
    artifact.kind === "html" &&
    artifact.agentId !== null &&
    artifact.version === version
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: sending a prompt into the open chat needs that
 * chat to be the publishing Agent's.
 */
export function canSendArtifactChatPrompt(
  artifact: LibraryArtifact | null | undefined,
  agentId: string | null,
  version: number | undefined,
): boolean {
  return (
    canUseArtifactAgentApi(artifact, version) &&
    agentId !== null &&
    artifact?.agentId === agentId
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: outside any chat, the same page may still ask
 * its publishing Agent for a Session of its own, on its latest version. The
 * server checks the artifact again on every prompt.
 */
export function canStartArtifactSession(
  artifact: LibraryArtifact | null | undefined,
  version: number | undefined,
): boolean {
  return canUseArtifactAgentApi(artifact, version);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: a page's conversations are served on the latest
 * version of an interactive HTML page an Agent published while that Agent is
 * live, as the page's requests are. The app knows only that much; the server
 * decides on the owner, the feature and sealing when a conversation opens.
 */
export function canUseArtifactConversations(
  artifact: LibraryArtifact | null | undefined,
  version: number | undefined,
  agentGone: boolean,
): boolean {
  return !agentGone && canUseArtifactAgentApi(artifact, version);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: why the app refuses a page's conversation calls
 * at once, without asking the server, or null when it asks: a past version
 * never chats, and a page whose Agent is gone shows its snapshot.
 */
export function artifactConversationRefusal(
  artifact: LibraryArtifact,
  version: number | undefined,
  agentGone: boolean,
): "past-version" | "agent-gone" | "invalid-request" | null {
  if (canUseArtifactConversations(artifact, version, agentGone)) return null;
  if (artifact.version !== version) return "past-version";
  return agentGone ? "agent-gone" : "invalid-request";
}
