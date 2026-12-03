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

function reconcileFrom(
  previous: readonly Message[],
  fresh: Message[],
  start: number,
): Message[] {
  const taken = new Set(
    fresh.filter((m) => m.role === "user").map((m) => m.id),
  );
  let cursor = start;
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

function startKey(m: Message): string | null {
  if (m.notice) return null;
  if (m.role === "user") return `u:${m.id}`;
  const first = m.parts[0];
  if ((first?.kind === "text" || first?.kind === "thought") && first.messageId)
    return `m:${first.messageId}`;
  if (first?.kind === "tool" && first.toolCallId)
    return `t:${first.toolCallId}`;
  return null;
}

function startKeys(messages: readonly Message[]): Map<string, number> {
  const at = new Map<string, number>();
  messages.forEach((m, i) => {
    const key = startKey(m);
    if (key !== null) at.set(key, at.has(key) ? -1 : i);
  });
  return at;
}

const shownBefore = (messages: readonly Message[], end: number): number =>
  messages.slice(0, end).filter((m) => !m.notice).length;

/**
 * UNIT_BOUNDARY_DESCRIPTION: Swaps a Session's freshly read tail in for what
 * the chat shows, without moving the view. The two join only at a message both
 * start with the same stable id: a prompt's id, the harness's id of a reply, or
 * a tool call's id, each starting exactly one message on each side. The first
 * such message of the tail is the join: every shown message before it stays,
 * since history before a message that still exists never changes, and the tail
 * gives the rest. Where the part of the tail before the join holds at least as
 * many messages as the shown part, the tail reaches as far back and replaces
 * everything. A tail that shares no such message with what is shown, one whose
 * id starts more than one message, or a shown part still streaming before the
 * join replaces everything too: a position in history is never guessed from
 * text. Within the tail, each reply or notice that matches a shown one keeps
 * the shown one's id: the same harness message or tool call, else text where
 * one starts the other. A projection gives every reply a fresh random id and
 * the thread keys its messages by id, so without this a refetch would rebuild
 * every bubble; a wrong match there only rebuilds one. A user message keeps its
 * own id, the harness's id of that prompt, which a rewind or a fork names.
 */
export function swapInFresh(
  previous: readonly Message[],
  fresh: Message[],
): Message[] {
  if (previous.length === 0 || fresh.length === 0) return fresh;
  const shownAt = startKeys(previous);
  const freshAt = startKeys(fresh);
  for (let k = 0; k < fresh.length; k++) {
    const key = startKey(fresh[k]!);
    const p = key === null ? undefined : shownAt.get(key);
    if (p === undefined) continue;
    if (p === -1 || freshAt.get(key!) === -1) return fresh;
    if (shownBefore(fresh, k) >= shownBefore(previous, p))
      return reconcileFrom(previous, fresh, 0);
    const older = previous.slice(0, p);
    if (older.some((m) => m.streaming)) return fresh;
    return [...older, ...reconcileFrom(previous, fresh.slice(k), p)];
  }
  return fresh;
}
