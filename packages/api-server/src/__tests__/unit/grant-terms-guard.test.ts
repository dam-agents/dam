import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// TEST_OVERVIEW: what a grant reaches is its scope, derived credential, tool access and channel limit. A sub-agent's grant stores none of them and is read with its parent's, and an empty value there means no limit, so code that reads those columns from the table itself gives a sub-agent more than its parent. Nothing structural stops such a read; this guard does. It fails when any source file but the one resolved read, `heldGrants`, reads one of the four columns, or reads whole rows of the table, so such a read has to arrive as a deliberate edit here. How a grant is held is decided by one writer, so the guard also fails when another file writes the table.

const PACKAGES = new URL("../../../../", import.meta.url).pathname;
const SOURCES = ["api-server/src", "db/src"];
const THE_READ = "db/src/held-grants.ts";
const THE_TABLE = "db/src/schema.ts";

const TERM = "(scope|derivedKey|toolAccess|channelLimit)";
const readsATerm = new RegExp(
  `\\bconnectionGrants(Table)?\\s*\\.\\s*${TERM}\\b`,
  "u",
);
const readsWholeRows =
  /\.select\(\s*\)\s*\.from\(\s*connectionGrants(Table)?\s*\)/u;
const namesTheTableInSql = /\b(public\.)?connection_grants\b/u;
const writesTheTable =
  /\b(insert|update)\s*\(\s*connectionGrants(Table)?\s*\)/u;
const THE_WRITER =
  "api-server/src/modules/connections/infrastructure/connections-repository.ts";

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .filter((entry) => !entry.parentPath.includes("__tests__"))
    .map((entry) => join(entry.parentPath, entry.name));
}

const offenders = (pattern: RegExp, allowed: readonly string[]): string[] =>
  SOURCES.flatMap((root) => sourceFiles(join(PACKAGES, root)))
    .map((file) => ({ file, path: relative(PACKAGES, file) }))
    .filter(({ path }) => !allowed.includes(path))
    .filter(({ file }) => pattern.test(readFileSync(file, "utf8")))
    .map(({ path }) => path);

describe("what a grant reaches is read in one place", () => {
  // TEST_SCENARIO: every source file of the api-server and the schema package, searched for a read of one of the four columns through the table's own identifiers.
  it("only the resolved read names a term column", () => {
    expect(offenders(readsATerm, [THE_READ])).toEqual([]);
  });

  // TEST_SCENARIO: a select with no column list returns every column, the four terms included, without naming one.
  it("no code reads whole rows of the table", () => {
    expect(offenders(readsWholeRows, [])).toEqual([]);
  });

  // TEST_SCENARIO: a query string names the table without the schema's identifiers, so matching identifiers alone would let a read through.
  it("no query string names the table", () => {
    expect(offenders(namesTheTableInSql, [THE_TABLE])).toEqual([]);
  });

  // TEST_SCENARIO: a grant is written as held through the parent by the one writer, which reads the parent itself; a second writer would have to decide that again.
  it("only the grants repository writes a grant", () => {
    expect(offenders(writesTheTable, [THE_WRITER])).toEqual([]);
  });

  // TEST_SCENARIO: the guard itself, against the read it exists to refuse.
  it("matches a read of a term from the table", () => {
    expect(readsATerm.test("key: connectionGrantsTable.derivedKey,")).toBe(
      true,
    );
    expect(
      readsWholeRows.test("db.select().from(connectionGrants).where(x)"),
    ).toBe(true);
    expect(readsATerm.test("agentId: connectionGrants.agentId")).toBe(false);
  });
});
