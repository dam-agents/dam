// UNIT_BOUNDARY_DESCRIPTION: the parts of a request path an audit log may carry, the path itself and the names of its query parameters, never a parameter's value: a signed link carries its signature in the query and a caller can put a token there, so a log line is no place for one. The whole path is still what the rules match and what an approval shows its owner.
export function auditPath(path: string): {
  path: string;
  queryParameters?: readonly string[];
} {
  const queryAt = path.indexOf("?");
  if (queryAt === -1) return { path };
  const pathname = path.slice(0, queryAt);
  const names = [
    ...new Set(
      path
        .slice(queryAt + 1)
        .split("&")
        .map((pair) => pair.split("=")[0] ?? "")
        .filter((name) => name !== ""),
    ),
  ];
  return names.length === 0
    ? { path: pathname }
    : { path: pathname, queryParameters: names };
}

// UNIT_BOUNDARY_DESCRIPTION: the rule fields an audit line records about the path a rule is written, edited or revoked for. It names the rule, which keeps the whole path because it matches it, but narrows the path in the log the same way a decision line does.
export function auditedRulePath(path: string): Record<string, unknown> {
  const audited = auditPath(path);
  return {
    pathPattern: audited.path,
    ...(audited.queryParameters
      ? { queryParameters: audited.queryParameters }
      : {}),
  };
}
