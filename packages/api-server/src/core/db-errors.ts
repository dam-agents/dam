interface DbErrorFields {
  code?: unknown;
  constraint_name?: unknown;
}

function anyCause(
  err: unknown,
  matches: (fields: DbErrorFields) => boolean,
): boolean {
  for (
    let cur: unknown = err, depth = 0;
    cur !== null && typeof cur === "object" && depth < 10;
    cur = (cur as { cause?: unknown }).cause, depth++
  )
    if (matches(cur as DbErrorFields)) return true;
  return false;
}

export function isUniqueViolation(
  err: unknown,
  constraintName?: string,
): boolean {
  return anyCause(
    err,
    ({ code, constraint_name }) =>
      code === "23505" &&
      (constraintName === undefined || constraint_name === constraintName),
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a failed write broke the named constraint, or a guard that raises under that name, read from the error or any cause under it. */
export function violatesConstraint(err: unknown, name: string): boolean {
  return anyCause(err, ({ constraint_name }) => constraint_name === name);
}
