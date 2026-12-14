interface FrameIds {
  kind?: string;
  message?: string;
  tool?: string;
  text?: string;
}

const TEXT_KINDS = new Set(["agent_message_chunk", "agent_thought_chunk"]);

function idsOf(line: string): FrameIds {
  try {
    const update = (
      JSON.parse(line) as {
        params?: {
          update?: {
            sessionUpdate?: string;
            messageId?: string;
            toolCallId?: string;
            content?: { type?: string; text?: unknown };
          };
        };
      }
    ).params?.update;
    const text =
      update?.content?.type === "text" &&
      typeof update.content.text === "string"
        ? update.content.text
        : undefined;
    return {
      kind: update?.sessionUpdate,
      message: update?.messageId,
      tool: update?.toolCallId,
      ...(text !== undefined && { text }),
    };
  } catch {
    return {};
  }
}

function withText(line: string, text: string): string {
  const frame = JSON.parse(line) as {
    params: { update: { content: { text: string } } };
  };
  frame.params.update.content.text = text;
  return JSON.stringify(frame);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the frames of `lines` a Replay Log does not hold
 * yet, given the `known` frames it holds: a frame of a message, or the
 * opening frame of a tool call, whose id is already there is left out, so a
 * repair that overlaps the log never repeats a reply or a tool call. A
 * message the log holds only the start of, as when a crash cut it after one
 * of its lines was written, keeps the rest: a harness frame whose text goes
 * on from the logged text comes back carrying only what follows it. An
 * update to a known tool call is kept, since it may be the one the log
 * missed.
 */
export function framesNotIn(
  known: readonly string[],
  lines: readonly string[],
): string[] {
  const logged = new Map<string, string>();
  const messages = new Set<string>();
  const tools = new Set<string>();
  for (const line of known) {
    const ids = idsOf(line);
    if (ids.message) {
      messages.add(ids.message);
      if (ids.kind && TEXT_KINDS.has(ids.kind) && ids.text !== undefined) {
        const key = `${ids.kind}:${ids.message}`;
        logged.set(key, (logged.get(key) ?? "") + ids.text);
      }
    }
    if (ids.kind === "tool_call" && ids.tool) tools.add(ids.tool);
  }
  const out: string[] = [];
  for (const line of lines) {
    const ids = idsOf(line);
    if (ids.message && messages.has(ids.message)) {
      const key = `${ids.kind ?? ""}:${ids.message}`;
      const held = logged.get(key);
      if (held === undefined || ids.text === undefined) continue;
      if (held.startsWith(ids.text)) {
        logged.set(key, held.slice(ids.text.length));
        continue;
      }
      if (ids.text.startsWith(held)) {
        logged.set(key, "");
        out.push(
          held === "" ? line : withText(line, ids.text.slice(held.length)),
        );
      }
      continue;
    }
    if (ids.kind === "tool_call" && ids.tool && tools.has(ids.tool)) continue;
    out.push(line);
  }
  return out;
}
