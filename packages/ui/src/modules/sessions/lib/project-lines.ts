import type { Message } from "../../../types.js";
import {
  applyUpdate,
  dropSuperseded,
  settleReplay,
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
