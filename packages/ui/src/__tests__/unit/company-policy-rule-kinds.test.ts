// TEST_OVERVIEW: the Operator's card lists the rules split from the company security policy. A rule that restricts an operation to some roles and a rule that grants it to them do opposite things to everyone else, so the card says each in its own words: an Operator can tell "only testers may" from "testers may".
import type { CompanyPolicy } from "api-server-api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CompanyPolicyRules } from "../../modules/company-policy/components/company-policy-rules.js";

const policyOf = (kind: "grant" | "restrict", roles: string[]): CompanyPolicy =>
  ({
    text: "the policy",
    version: 2,
    rulesVersion: 2,
    rules: [
      {
        text: "the sentence",
        kind,
        operations: [
          { host: "mcp.example.com", tool: "issue_write", operation: "close" },
        ],
        agents: [],
        roles,
      },
    ],
  }) as unknown as CompanyPolicy;

const lineOf = (kind: "grant" | "restrict", roles: string[]) =>
  renderToStaticMarkup(
    createElement(CompanyPolicyRules, { policy: policyOf(kind, roles) }),
  );

describe("the rules on the company security policy card", () => {
  // TEST_SCENARIO: "Only testers may close issues." restricts the operation, so its line says the role is needed.
  it("says a restrict needs the role", () => {
    const html = lineOf("restrict", ["tester"]);
    expect(html).toContain(
      "Covers issue_write.close, on every agent. Needs the role tester.",
    );
    expect(html).not.toContain("Open to");
  });

  // TEST_SCENARIO: "Developers and testers may close issues." grants the operation. Its line says whom it is open to and never that the role is needed, which would read as a restrict.
  it("says a grant is open to the role", () => {
    const html = lineOf("grant", ["developer", "tester"]);
    expect(html).toContain(
      "Covers issue_write.close, on every agent. Open to the role developer or tester.",
    );
    expect(html).not.toContain("Needs the role");
  });
});
