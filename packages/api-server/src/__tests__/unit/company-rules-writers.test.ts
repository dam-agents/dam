import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { appRouter } from "api-server-api/router";

// TEST_OVERVIEW: the company security policy's rules are read-only in the product: the only way to change them is to edit the policy's text, which Sentry splits again. Nothing structural stops other code from writing `company_rules`, so this guard does: only the company policy's repository names the table, only the rules writer replaces them, and only the in-cluster Sentry API, behind the install's service token, calls that writer. The app's API offers the policy's text alone: a read and a save of the text, a read of the rules that cover an Agent, and no procedure of a single rule.

const SOURCE_ROOT = new URL("../../", import.meta.url).pathname;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .filter((entry) => !entry.parentPath.includes("__tests__"))
    .map((entry) => join(entry.parentPath, entry.name));
}

const filesMatching = (pattern: RegExp): string[] =>
  sourceFiles(SOURCE_ROOT)
    .filter((file) => pattern.test(readFileSync(file, "utf8")))
    .map((file) => relative(SOURCE_ROOT, file))
    .sort();

describe("who writes the company rules", () => {
  // TEST_SCENARIO: the table's identifier from the database package and its SQL name appear only in the company policy's repository, so no other module can read or write the rows directly.
  it("names the table in the company policy's repository only", () => {
    expect(
      filesMatching(
        /import\s*\{[^}]*\bcompanyRules\b[^}]*\}\s*from\s*"db"|\bcompany_rules\b/u,
      ),
    ).toEqual([
      "modules/company-policy/infrastructure/company-policy-repository.ts",
    ]);
  });

  // TEST_SCENARIO: the repository's replacement of the rules is called by the rules writer alone, and the writer is reached only from the Sentry API's wiring.
  it("replaces the rules from the Sentry API only", () => {
    expect(filesMatching(/\.replaceRules\(version/u)).toEqual([
      "modules/company-policy/services/company-policy-service.ts",
    ]);
    expect(filesMatching(/\.rules\.write\(/u)).toEqual(["bootstrap.ts"]);
    expect(readFileSync(join(SOURCE_ROOT, "bootstrap.ts"), "utf8")).toMatch(
      /const sentryDeps =[\s\S]*companyPolicy\.rules\.write\(/u,
    );
  });

  // TEST_SCENARIO: the app's API has the Operator's read of the policy and save of its text, and a read of the rules that cover an Agent for its tool access; the only mutation takes the text alone, so no procedure creates, edits or deletes a single rule.
  it("offers no procedure of a single rule", () => {
    const procedures = Object.entries(
      appRouter._def.procedures as unknown as Record<
        string,
        { _def: { type: string; inputs: unknown[] } }
      >,
    ).filter(([name]) => /company/iu.test(name));
    expect(procedures.map(([name, p]) => [name, p._def.type]).sort()).toEqual([
      ["companyPolicy.forAgent", "query"],
      ["companyPolicy.get", "query"],
      ["companyPolicy.save", "mutation"],
    ]);
    const save = procedures.find(([name]) => name === "companyPolicy.save")!;
    const [input] = save[1]._def.inputs as {
      safeParse(v: unknown): { success: boolean; data?: unknown };
    }[];
    expect(input!.safeParse({ text: "x", rules: [] }).data).toEqual({
      text: "x",
    });
  });
});
