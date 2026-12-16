import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { appRouter } from "api-server-api/router";

// TEST_OVERVIEW: an Agent's policy rules are read-only in the product: the only way to change them is to edit the policy's text, which Sentry splits again. Nothing structural stops other code from writing `agent_policy_rules`, so this guard does: only the agent policy's repository names the table, only the rules writer replaces them, and only the in-cluster Sentry API, behind the install's service token, calls that writer. The app's API offers the policy's text alone: a read of an Agent's policy and a save of its text, a read of the rules that cover the Agent on a Connection for its tool access, and no procedure of a single rule.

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

describe("who writes an Agent's policy rules", () => {
  // TEST_SCENARIO: the table's identifier from the database package and its SQL name appear only in the agent policy's repository, so no other module can read or write the rows directly.
  it("names the table in the agent policy's repository only", () => {
    expect(
      filesMatching(
        /import\s*\{[^}]*\bagentPolicyRules\b[^}]*\}\s*from\s*"db"|\bagent_policy_rules\b/u,
      ),
    ).toEqual([
      "modules/agent-policy/infrastructure/agent-policy-repository.ts",
    ]);
  });

  // TEST_SCENARIO: the repository's replacement of an Agent's rules is called by the rules writer alone, and the writer is reached only from the Sentry API's wiring.
  it("replaces the rules from the Sentry API only", () => {
    expect(filesMatching(/\.replaceRules\(\s*agentId/u)).toEqual([
      "modules/agent-policy/services/agent-policy-service.ts",
    ]);
    expect(filesMatching(/agentPolicy\.rules\.write\(/u)).toEqual([
      "bootstrap.ts",
    ]);
    expect(readFileSync(join(SOURCE_ROOT, "bootstrap.ts"), "utf8")).toMatch(
      /const sentryDeps =[\s\S]*agentPolicy\.rules\.write\(/u,
    );
  });

  // TEST_SCENARIO: the app's API has a read of an Agent's policy and of the rules that cover it on a Connection, and the owner's save of its text, which takes the Agent and the text alone, so no procedure creates, edits or deletes a single rule.
  it("offers no procedure of a single rule", () => {
    const procedures = Object.entries(
      appRouter._def.procedures as unknown as Record<
        string,
        { _def: { type: string; inputs: unknown[] } }
      >,
    ).filter(([name]) => /agentpolic/iu.test(name));
    expect(procedures.map(([name, p]) => [name, p._def.type]).sort()).toEqual([
      ["agentPolicy.forConnection", "query"],
      ["agentPolicy.get", "query"],
      ["agentPolicy.save", "mutation"],
    ]);
    const save = procedures.find(([name]) => name === "agentPolicy.save")!;
    const [input] = save[1]._def.inputs as {
      safeParse(v: unknown): { success: boolean; data?: unknown };
    }[];
    expect(
      input!.safeParse({ agentId: "agent-q", text: "x", rules: [] }).data,
    ).toEqual({ agentId: "agent-q", text: "x" });
  });
});
