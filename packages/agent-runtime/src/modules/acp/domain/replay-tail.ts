import { isNonNullObject, parseFrame } from "api-server-api";

type FrameShape =
  | { kind: "chunk"; run: string }
  | { kind: "tool_call" | "tool_call_update"; toolCallId: string }
  | { kind: "other" };

const CHUNK_UPDATES = new Set([
  "user_message_chunk",
  "agent_message_chunk",
  "agent_thought_chunk",
]);

function sessionUpdateOf(line: string): Record<string, unknown> | null {
  const frame = parseFrame(line);
  if (!isNonNullObject(frame) || frame.method !== "session/update") return null;
  const params = frame.params;
  if (!isNonNullObject(params)) return null;
  return isNonNullObject(params.update) ? params.update : null;
}

function shapeOf(line: string): FrameShape {
  const update = sessionUpdateOf(line);
  const kind = update?.sessionUpdate;
  if (!update || typeof kind !== "string") return { kind: "other" };
  if (CHUNK_UPDATES.has(kind)) {
    const messageId =
      typeof update.messageId === "string" ? update.messageId : "";
    return { kind: "chunk", run: `${kind}:${messageId}` };
  }
  if (
    (kind === "tool_call" || kind === "tool_call_update") &&
    typeof update.toolCallId === "string"
  ) {
    return { kind, toolCallId: update.toolCallId };
  }
  return { kind: "other" };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Picks where a replay of the newest `size` frames
 * starts, counting them as the Replay Log stores them: a run of one message's
 * streamed chunks counts once, as the one line it becomes there. So a tail of
 * a live Session, held a chunk per frame, reaches as far back as one read
 * from its file. The cut is moved back so it never splits such a run and
 * never parts a tool call from its updates: the client would show half a
 * sentence, or drop updates for a tool call it never saw. An update whose
 * tool_call is not among the frames at all cannot be helped, so it does not
 * move the cut.
 */
export function tailStart(
  frames: readonly { line: string }[],
  size: number,
): number {
  if (frames.length <= size) return 0;
  const shapes: FrameShape[] = [];
  const shapeAt = (i: number): FrameShape =>
    (shapes[i] ??= shapeOf(frames[i]!.line));
  const continuesRun = (i: number): boolean => {
    const here = shapeAt(i);
    const before = shapeAt(i - 1);
    return (
      here.kind === "chunk" &&
      before.kind === "chunk" &&
      here.run === before.run
    );
  };
  let cut = frames.length;
  for (let counted = 0; cut > 0 && counted < size;) {
    cut -= 1;
    if (cut === 0 || !continuesRun(cut)) counted += 1;
  }
  if (cut === 0) return 0;
  const walkBack = (ignored: ReadonlySet<string>) => {
    const unopened = new Set<string>();
    const include = (i: number): void => {
      const shape = shapeAt(i);
      if (shape.kind === "tool_call") unopened.delete(shape.toolCallId);
      else if (
        shape.kind === "tool_call_update" &&
        !ignored.has(shape.toolCallId)
      )
        unopened.add(shape.toolCallId);
    };
    for (let i = frames.length - 1; i >= cut; i--) include(i);
    let start = cut;
    while (start > 0 && (unopened.size > 0 || continuesRun(start))) {
      start -= 1;
      include(start);
    }
    return { start, unopened };
  };
  const first = walkBack(new Set());
  return first.unopened.size === 0
    ? first.start
    : walkBack(first.unopened).start;
}

function opensUserTurn(
  frames: readonly { line: string }[],
  i: number,
): boolean {
  const kindAt = (j: number) =>
    j < 0 ? null : sessionUpdateOf(frames[j]!.line)?.sessionUpdate;
  return kindAt(i) === "user_message_chunk" && kindAt(i - 1) !== kindAt(i);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Where a history read of the newest `tail` frames
 * starts: the tail cut, moved back to the prompt that opens its turn, so a
 * reader shown only the newest frames sees each reply under the prompt it
 * answers. A log with no prompt before the cut keeps the cut.
 */
export function historyTailStart(
  lines: readonly string[],
  tail: number,
): number {
  const frames = lines.map((line) => ({ line }));
  const start = tailStart(frames, tail);
  for (let i = start; i >= 0; i--) if (opensUserTurn(frames, i)) return i;
  return start;
}
