const STARTED = "platform/turnStarted";
const ENDED = "platform/turnEnded";

function methodOf(line: string): string | null {
  if (!line.includes(STARTED) && !line.includes(ENDED)) return null;
  try {
    const method = (JSON.parse(line) as { method?: unknown }).method;
    return typeof method === "string" ? method : null;
  } catch {
    return null;
  }
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the turn rule of a cold open. The Session
 * Controller writes a start and an end line for every turn, so a log whose
 * last turn line is a start was cut off while a turn ran, by a crash or a
 * fault, and may be missing what that turn wrote after the cut. A log whose
 * last turn line is an end, or that has no turn lines, ended between turns:
 * nothing was writing when it stopped.
 */
export function endsMidTurn(lines: readonly string[]): boolean {
  for (let i = lines.length - 1; i >= 0; i--) {
    const method = methodOf(lines[i]!);
    if (method === STARTED) return true;
    if (method === ENDED) return false;
  }
  return false;
}
