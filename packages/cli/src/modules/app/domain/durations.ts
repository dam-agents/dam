/**
 * UNIT_BOUNDARY_DESCRIPTION: reads an App's expiry as a person or an agent
 * types it: "never", an ISO date-time, or a number of hours or days from now
 * ("48h", "7d"). The server caps it at the install's maximum.
 */
export function parseExpiry(
  value: string,
  now: Date = new Date(),
): { ok: true; value: string } | { ok: false; message: string } {
  const trimmed = value.trim();
  if (trimmed.toLowerCase() === "never") return { ok: true, value: "never" };
  const relative = /^(\d+)\s*([hd])$/.exec(trimmed);
  const at = relative
    ? new Date(
        now.getTime() +
          Number(relative[1]) * (relative[2] === "d" ? 24 : 1) * 3_600_000,
      )
    : new Date(trimmed);
  if (Number.isNaN(at.getTime()))
    return {
      ok: false,
      message: `--expires: ${value} is not a date, a number of hours or days ("48h", "7d"), or "never"`,
    };
  return { ok: true, value: at.toISOString() };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: reads an idle timeout in minutes, hours or days
 * ("90m", "4h", "1d") into whole minutes. "never" and a zero, bare or with a
 * unit, keep the App awake; any other word or bare number is refused, so
 * "off" or "60" is not guessed at. The server caps it at the install's maximum.
 */
export function parseIdleTimeout(
  value: string,
): { ok: true; value: number | "never" } | { ok: false; message: string } {
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "never" || /^0+\s*[mhd]?$/.test(trimmed))
    return { ok: true, value: "never" };
  const parsed = /^(\d+)\s*([mhd])$/.exec(trimmed);
  if (!parsed)
    return {
      ok: false,
      message: `--idle-timeout: ${value} is not a number of minutes, hours or days ("90m", "4h"), or "never"`,
    };
  const minutes =
    Number(parsed[1]) * (parsed[2] === "d" ? 1440 : parsed[2] === "h" ? 60 : 1);
  if (!Number.isSafeInteger(minutes))
    return { ok: false, message: `--idle-timeout: ${value} is too long` };
  return { ok: true, value: minutes };
}
