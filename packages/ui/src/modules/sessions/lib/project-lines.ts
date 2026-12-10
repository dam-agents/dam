import type { Message } from "../../../types.js";
import {
  applyUpdate,
  dropSuperseded,
  settleReplay,
  withWorkingReply,
} from "../../acp/session-projection.js";
import type { CachedLine } from "./session-cache.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: Turns the lines a Session's load and its live
 * updates delivered into the messages the chat shows, the one projection a
 * load, a return drawn from the browser's copy and a catch-up all share, so
 * the same lines always draw the same conversation.
 */
export function projectLines(
  lines: readonly CachedLine[],
  opts: { turnInFlight: boolean; superseded?: readonly string[] },
): Message[] {
  return dropSuperseded(
    settleReplay(
      lines.reduce<Message[]>(
        (acc, { update, frame }) => applyUpdate(acc, update, frame),
        [],
      ),
      { turnInFlight: opts.turnInFlight },
    ),
    [...(opts.superseded ?? [])],
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Whether the browser's copy of a Session ends in a
 * turn that had started and not ended when the chat last showed it. The copy
 * keeps the turn's start and end lines with the rest, so a copy whose last
 * turn line is a start was left while the agent worked.
 */
export function turnOpenIn(lines: readonly CachedLine[]): boolean {
  for (let i = lines.length - 1; i >= 0; i--) {
    const kind = lines[i]!.update.sessionUpdate;
    if (kind === "platform_turn_ended") return false;
    if (kind === "platform_turn_started" || kind === "platform_prompt_started")
      return true;
  }
  return false;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The conversation a return draws from the
 * browser's copy before its load answers. A turn the copy left open, or one
 * the Session list shows running, keeps its reply working, and a turn with no
 * reply yet gets a working reply last, so the agent shows as working at once;
 * the load's answer then confirms it or ends it.
 */
export function projectReturn(
  lines: readonly CachedLine[],
  opts: { listedRunning: boolean },
): Message[] {
  const running = opts.listedRunning || turnOpenIn(lines);
  return withWorkingReply(
    projectLines(lines, { turnInFlight: running }),
    running,
  );
}
