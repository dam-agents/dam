import type { Message } from "../../../types.js";
import { isOpenTool } from "./quiet-turn.js";

export const NO_ANSWER_QUIET_MS = 60_000;

/**
 * UNIT_BOUNDARY_DESCRIPTION: A model can end its turn right after a tool step
 * and write no answer, and the harness still reports the turn as done. Such a
 * reply looks like a finished one, so the chat marks it — but only the latest
 * message of the thread, and only while nothing streams or waits and its last
 * step is done. A harness such as Claude Code shows each model call of a cycle
 * it started on its own as a message of its own, ending on a tool step while
 * the agent works on; none of those carries the mark.
 */
export function replyWithoutAnswer(
  messages: readonly Message[],
): string | null {
  if (messages.some((m) => m.streaming || m.queued)) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.notice) continue;
    return endsWithoutAnswer(m) ? m.id : null;
  }
  return null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The next model call of a cycle can take a while
 * to show its first output after a step ends, so a reply counts as unanswered
 * only once the agent has been quiet this long. An unknown time is an old one.
 */
export function noAnswerDue(
  times: readonly (string | null | undefined)[],
  now: Date,
): boolean {
  const known = times.flatMap((t) => (t ? [Date.parse(t)] : []));
  if (known.length === 0) return true;
  return now.getTime() - Math.max(...known) >= NO_ANSWER_QUIET_MS;
}

function endsWithoutAnswer(message: Message): boolean {
  if (message.role !== "assistant") return false;
  if (
    message.stopped ||
    message.stoppedAtOutputLimit ||
    message.error !== undefined
  )
    return false;
  const visible = message.parts.filter(
    (p) => p.kind !== "thought" && p.kind !== "verdict",
  );
  const last = visible[visible.length - 1];
  return last?.kind === "tool" && !isOpenTool(last);
}
