interface FrameIds {
  kind?: string;
  message?: string;
  tool?: string;
}

function idsOf(line: string): FrameIds {
  try {
    const update = (
      JSON.parse(line) as {
        params?: {
          update?: {
            sessionUpdate?: string;
            messageId?: string;
            toolCallId?: string;
          };
        };
      }
    ).params?.update;
    return {
      kind: update?.sessionUpdate,
      message: update?.messageId,
      tool: update?.toolCallId,
    };
  } catch {
    return {};
  }
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the frames of `lines` a Replay Log does not hold
 * yet, given the `known` frames it holds: a frame of a message, or the
 * opening frame of a tool call, whose id is already there is left out, so a
 * repair that overlaps the log never repeats a reply or a tool call. An update
 * to a known tool call is kept, since it may be the one the log missed.
 */
export function framesNotIn(
  known: readonly string[],
  lines: readonly string[],
): string[] {
  const messages = new Set<string>();
  const tools = new Set<string>();
  for (const line of known) {
    const ids = idsOf(line);
    if (ids.message) messages.add(ids.message);
    if (ids.kind === "tool_call" && ids.tool) tools.add(ids.tool);
  }
  return lines.filter((line) => {
    const ids = idsOf(line);
    if (ids.message && messages.has(ids.message)) return false;
    if (ids.kind === "tool_call" && ids.tool && tools.has(ids.tool))
      return false;
    return true;
  });
}
