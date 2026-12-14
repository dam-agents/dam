interface OrderedRule {
  method: string;
  pathPattern: string;
  verdict?: string;
}

// UNIT_BOUNDARY_DESCRIPTION: whether a rule's path pattern matches every path a request carries, read as the gate reads it: `*` stands for any run of characters and every other character stands for itself. A request's path is never empty and an inspected one starts with `/`, so `*`, `/*`, `**` and `*/*` match every path, and `/`, `*/`, `/*/`, `/_*` or `/api/*` do not.
export function patternCoversEveryPath(pathPattern: string): boolean {
  const parts = pathPattern.split("*");
  if (parts.length === 1) return false;
  const slashes = parts.filter((part) => part === "/").length;
  const otherText = parts.some((part) => part !== "" && part !== "/");
  return !otherText && slashes <= 1 && parts[parts.length - 1] !== "/";
}

// UNIT_BOUNDARY_DESCRIPTION: whether the gate tries rule `a` strictly before rule `b` when both speak for a request under the same host pattern, as its ORDER BY does: a named method first, then a named path, then the longer path counted as PostgreSQL's `length` counts it, and a deny before an allow when those tie. The gate breaks that last tie by verdict, so two rules that differ only in verdict are not a tie.
export function ranksBefore(a: OrderedRule, b: OrderedRule): boolean {
  if ((a.method === "*") !== (b.method === "*")) return a.method !== "*";
  if ((a.pathPattern === "*") !== (b.pathPattern === "*"))
    return a.pathPattern !== "*";
  const [lengthA, lengthB] = [
    [...a.pathPattern].length,
    [...b.pathPattern].length,
  ];
  if (lengthA !== lengthB) return lengthA > lengthB;
  return a.verdict === "deny" && b.verdict !== "deny";
}

const literalPrefix = (pathPattern: string): string =>
  pathPattern.split("*")[0]!;

// UNIT_BOUNDARY_DESCRIPTION: whether two rules may speak for one request's method and path. Methods do when they are the same or one is `*`. Path patterns are read as overlapping unless their literal text before the first `*` differs with neither a prefix of the other, compared without case, as a GitHub deny is. Overlap is the safe answer for a caller that must not miss one.
export function mayMatchOneRequest(a: OrderedRule, b: OrderedRule): boolean {
  if (a.method !== "*" && b.method !== "*" && a.method !== b.method)
    return false;
  const [pa, pb] = [
    literalPrefix(a.pathPattern).toLowerCase(),
    literalPrefix(b.pathPattern).toLowerCase(),
  ];
  return pa.startsWith(pb) || pb.startsWith(pa);
}

// UNIT_BOUNDARY_DESCRIPTION: whether rule `wide` speaks for every request rule `narrow` speaks for, under the same host pattern and port. Its method is `*` or the same one. Its path pattern matches every path, or is the same pattern, or is literal text with one trailing `*` that the other's literal text starts with. Any other pair is read as not covered, which is the safe answer for a caller that widens nothing on a doubt.
export function coversEveryRequestOf(
  wide: OrderedRule,
  narrow: OrderedRule,
): boolean {
  if (wide.method !== "*" && wide.method !== narrow.method) return false;
  if (patternCoversEveryPath(wide.pathPattern)) return true;
  if (wide.pathPattern === narrow.pathPattern) return true;
  const trailing = /^([^*]*)\*+$/.exec(wide.pathPattern);
  return (
    trailing !== null &&
    literalPrefix(narrow.pathPattern).startsWith(trailing[1]!)
  );
}
