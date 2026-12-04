// UNIT_BOUNDARY_DESCRIPTION: the parts of a request path a security log may carry, the path itself and the names of its query parameters, never a parameter's value: a signed link carries its signature in the query and a caller can put a token there, so a log line is no place for one. The whole path is still what the rules match and what an approval shows its owner.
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
