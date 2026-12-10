import { toolOutputTexts } from "agent-runtime-api";
import { artifactTouchPayloadSchema } from "api-server-api";

export interface ArtifactTouch {
  sessionId: string;
  artifactId: string;
  version: number;
}

export interface ToolCallOutcome {
  sessionId: string;
  artifactTouch: ArtifactTouch | null;
}

interface ToolCallUpdate {
  sessionUpdate?: unknown;
  status?: unknown;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Reads what a finished tool call in a Session
 * reported, once, from the one output array the frame carries: an artifact
 * touch, which the artifacts panel records.
 */
export function toolCallOutcomeIn(frame: unknown): ToolCallOutcome | null {
  const params = (frame as { params?: unknown } | null)?.params;
  const sessionId = (params as { sessionId?: unknown } | null)?.sessionId;
  if (typeof sessionId !== "string" || sessionId === "") return null;
  const update = (params as { update?: ToolCallUpdate } | null)?.update;
  if (update?.sessionUpdate !== "tool_call_update") return null;
  if (update.status !== "completed") return null;

  const texts = toolOutputTexts(update);
  return {
    sessionId,
    artifactTouch: artifactTouchOf(texts, sessionId),
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The artifact one output of a finished tool call
 * touched, read from the `platform_artifact_touch` payload inside it.
 */
function artifactTouchOf(
  texts: readonly string[],
  sessionId: string,
): ArtifactTouch | null {
  for (const text of texts) {
    const marker = artifactTouchMarkerIn(text);
    if (marker) return { sessionId, ...marker };
  }
  return null;
}

function artifactTouchMarkerIn(
  text: string,
): { artifactId: string; version: number } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const result = artifactTouchPayloadSchema.safeParse(parsed);
  if (!result.success) return null;
  const { artifactId, version } = result.data.platform_artifact_touch;
  return { artifactId, version };
}
