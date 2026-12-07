export function parseTimeout(
  raw: string | undefined,
  defaultSeconds: number,
  opts?: { integer?: boolean },
): number | null {
  if (raw === undefined) return defaultSeconds;
  const n = Number(raw);
  const valid = opts?.integer ? Number.isInteger(n) : Number.isFinite(n);
  if (!valid || n <= 0) return null;
  return n;
}
