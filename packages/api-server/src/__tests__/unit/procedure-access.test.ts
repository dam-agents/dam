// TEST_OVERVIEW: every API call declares the one permission it needs and the resource that permission applies to, and the declarations are printed to a file a reviewer reads line by line; together with the record of the access decision, it says who may call each procedure. A read permission never changes anything.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { isPermission, type ProcedureAccess } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { describe, expect, it } from "vitest";

interface Declared {
  type: string;
  access: Partial<ProcedureAccess> | undefined;
}

const procedures = Object.entries(
  appRouter._def.procedures as unknown as Record<
    string,
    { _def: { type: string; meta?: Partial<ProcedureAccess> } }
  >,
).map(([path, procedure]): [string, Declared] => [
  path,
  { type: procedure._def.type, access: procedure._def.meta },
]);

const RECORD = fileURLToPath(
  new URL("./procedure-access.json", import.meta.url),
);

describe("the access every procedure declares", () => {
  // TEST_SCENARIO: no procedure is reachable without a declaration: each names a permission of the table and one of the four resource kinds.
  it("names a permission and a resource for every procedure", () => {
    const undeclared = procedures.filter(
      ([, { access }]) =>
        access?.permission === undefined ||
        !isPermission(access.permission) ||
        !["agent", "agents", "account", "install"].includes(access.on ?? ""),
    );
    expect(undeclared.map(([path]) => path)).toEqual([]);
  });

  // TEST_SCENARIO: a procedure that needs only a read permission is a query or a subscription, never a mutation, so whoever may read can never change anything through it.
  it("never lets a read permission change anything", () => {
    const changingReads = procedures.filter(
      ([, { type, access }]) =>
        type === "mutation" && access?.permission?.endsWith(":read") === true,
    );
    expect(changingReads.map(([path]) => path)).toEqual([]);
  });

  // TEST_SCENARIO: the declaration of every procedure is the one the record lists; any change to what a procedure needs is a changed line of that file.
  it("declares for each procedure what the record lists", () => {
    const found = Object.fromEntries(
      [...procedures]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([path, { type, access }]) => [
          path,
          `${type} ${access?.permission} on ${access?.on}`,
        ]),
    );
    if (process.env.RECORD_ACCESS_DECISIONS === "1")
      writeFileSync(RECORD, `${JSON.stringify(found, null, 2)}\n`);
    expect(found).toEqual(JSON.parse(readFileSync(RECORD, "utf8")));
  });
});
