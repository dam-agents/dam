import type { Message } from "../../../types.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: A model can end its turn right after a tool step
 * and write no answer, and the harness still reports the turn as done. Such a
 * reply looks like a finished one, so the chat marks it: the last reply of a
 * turn that ended on its own, with a tool step as its last visible part and no
 * text after it. A message sent into a running turn closes the reply above it
 * while the turn goes on below, so only a turn's last reply counts.
 */
export function repliesWithoutAnswer(
  messages: readonly Message[],
): ReadonlySet<string> {
  const seen = new Set<string>();
  const marked = new Set<string>();
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== "assistant" || m.notice) continue;
    const turn = m.turnId ?? m.promptId;
    if (turn !== undefined) {
      if (seen.has(turn)) continue;
      seen.add(turn);
    }
    if (endsWithoutAnswer(m)) marked.add(m.id);
  }
  return marked;
}

function endsWithoutAnswer(message: Message): boolean {
  if (message.streaming || message.queued) return false;
  if (
    message.stopped ||
    message.stoppedAtOutputLimit ||
    message.error !== undefined
  )
    return false;
  const visible = message.parts.filter(
    (p) => p.kind !== "thought" && p.kind !== "verdict",
  );
  return visible[visible.length - 1]?.kind === "tool";
}
