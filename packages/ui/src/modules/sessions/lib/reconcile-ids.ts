import type { Message } from "../../../types.js";

const LOOKAHEAD = 64;

function anchorOf(m: Message): string | null {
  for (const part of m.parts) {
    if ((part.kind === "text" || part.kind === "thought") && part.messageId)
      return `m:${part.messageId}`;
    if (part.kind === "tool" && part.toolCallId) return `t:${part.toolCallId}`;
  }
  return null;
}

function firstText(m: Message): string {
  for (const part of m.parts)
    if (part.kind === "text" || part.kind === "thought") return part.text;
  return "";
}

function sameMessage(prev: Message, next: Message): boolean {
  if (prev.role !== next.role || !!prev.notice !== !!next.notice) return false;
  if (prev.role === "user") return prev.id === next.id;
  const a = anchorOf(prev);
  const b = anchorOf(next);
  if (a !== null || b !== null) return a === b;
  const x = firstText(prev);
  const y = firstText(next);
  if (x === "" && y === "")
    return (prev.turnId ?? prev.promptId) === (next.turnId ?? next.promptId);
  return x.startsWith(y) || y.startsWith(x);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Keeps the chat from remounting when a Session's
 * history is read again and swapped in. A projection gives every agent reply
 * and notice a fresh random id, and the thread keys its messages by id, so a
 * refetch would rebuild every bubble, lose what a person expanded and move the
 * view. This walks the fresh messages in order against the ones on screen and
 * gives each reply or notice that matches a shown one the shown one's id: the
 * same harness message or tool call, else text where one starts the other.
 * Only order-preserving matches count. A user message keeps its own id, the
 * harness's id of that prompt, which a rewind or a fork names.
 */
export function reconcileIds(
  previous: readonly Message[],
  fresh: Message[],
): Message[] {
  if (previous.length === 0 || fresh.length === 0) return fresh;
  const taken = new Set(
    fresh.filter((m) => m.role === "user").map((m) => m.id),
  );
  let cursor = 0;
  let changed = false;
  const out = fresh.map((next) => {
    const end = Math.min(previous.length, cursor + LOOKAHEAD);
    for (let j = cursor; j < end; j++) {
      const prev = previous[j]!;
      if (!sameMessage(prev, next)) continue;
      cursor = j + 1;
      if (next.role === "user" || prev.id === next.id || taken.has(prev.id))
        return next;
      taken.add(prev.id);
      changed = true;
      return { ...next, id: prev.id };
    }
    return next;
  });
  return changed ? out : fresh;
}
